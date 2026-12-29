mod db;
mod http;
mod json;

use std::io;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{DateTime, SecondsFormat, Utc};
use http::{Reply, Request};
use rusqlite::Connection;
use serde::Serialize;

const WORKERS: usize = 4;

pub struct Config {
    pub endereco: String,
    pub banco: PathBuf,
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            endereco: std::env::var("CONVERSAS_ENDERECO")
                .unwrap_or_else(|_| "127.0.0.1:8080".to_owned()),
            banco: std::env::var_os("CONVERSAS_BANCO")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/data/conversas.sqlite")),
        }
    }
}

#[derive(Debug)]
pub enum ServeError {
    Listener(io::Error),
    Database(rusqlite::Error),
    WorkerPanicked,
}

pub fn serve(listener: TcpListener, path: &Path, stop: &AtomicBool) -> Result<(), ServeError> {
    listener
        .set_nonblocking(true)
        .map_err(ServeError::Listener)?;
    let mut admin = db::connect(path).map_err(ServeError::Database)?;
    db::migrate(&mut admin).map_err(ServeError::Database)?;
    let connections = (0..WORKERS)
        .map(|_| db::connect(path))
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(ServeError::Database)?;

    let workers = thread::scope(|scope| {
        let mut handles = Vec::with_capacity(WORKERS);
        let mut result = Ok(());
        for mut connection in connections {
            let listener = &listener;
            match thread::Builder::new().spawn_scoped(
                scope,
                move || match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    worker(listener, &mut connection, stop)
                })) {
                    Ok(result) => result,
                    Err(_) => {
                        stop.store(true, Ordering::Relaxed);
                        Err(ServeError::WorkerPanicked)
                    }
                },
            ) {
                Ok(handle) => handles.push(handle),
                Err(error) => {
                    stop.store(true, Ordering::Relaxed);
                    result = Err(ServeError::Listener(error));
                    break;
                }
            }
        }
        for handle in handles {
            let status = handle.join().unwrap_or(Err(ServeError::WorkerPanicked));
            result = result.and(status);
        }
        result
    });
    let checkpoint = db::checkpoint(&admin).map_err(ServeError::Database);
    workers.and(checkpoint)
}

fn worker(
    listener: &TcpListener,
    connection: &mut Connection,
    stop: &AtomicBool,
) -> Result<(), ServeError> {
    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _)) => {
                // Accepted sockets may inherit nonblocking mode on some platforms.
                if stream.set_nonblocking(false).is_ok() {
                    let _ =
                        http::serve_connection(stream, stop, |request| route(connection, request));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20));
            }
            // The client gave up before being served; that is not a listener failure.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::Interrupted
                        | io::ErrorKind::ConnectionAborted
                        | io::ErrorKind::ConnectionReset
                ) => {}
            Err(error) => {
                stop.store(true, Ordering::Relaxed);
                return Err(ServeError::Listener(error));
            }
        }
    }
    Ok(())
}

fn route(db: &mut Connection, mut request: Request<'_, '_>) -> Reply {
    match dispatch(db, &mut request) {
        Ok(reply) | Err(reply) => reply,
    }
}

fn dispatch(db: &mut Connection, request: &mut Request<'_, '_>) -> Result<Reply, Reply> {
    if !request
        .header("Host")
        .ok()
        .flatten()
        .is_some_and(valid_host)
    {
        return Err(Reply::error(403, "host_invalido", "Host não permitido."));
    }
    let target = request.target;
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if (path == "/v1" || path.starts_with("/v1/"))
        && request.header("X-AI-Lab").ok().flatten() != Some(b"1".as_slice())
    {
        return Err(Reply::error(
            403,
            "cabecalho_obrigatorio",
            "Envie o cabeçalho X-AI-Lab: 1.",
        ));
    }

    if path == "/cofre" {
        if !matches!(request.header("Origin"), Ok(None))
            || request.header("X-AI-Lab").ok().flatten() != Some(b"1".as_slice())
        {
            return Err(Reply::error(
                403,
                "origem_invalida",
                "Use o serviço sem Origin e com X-AI-Lab: 1.",
            ));
        }
        if !query.is_empty() {
            return Err(Reply::invalid());
        }
        return vault(db, request);
    }
    if path == "/health" {
        return if request.method != "GET" {
            Err(method_not_allowed())
        } else if matches!(db::health(db), Ok(1)) {
            Ok(Reply::text(200, b"ok"))
        } else {
            Err(Reply::error(
                503,
                "banco_indisponivel",
                "Banco de dados indisponível.",
            ))
        };
    }

    if path == "/v1/conversas" {
        return if request.method == "GET" {
            list(db, query)
        } else {
            Err(method_not_allowed())
        };
    }
    let id = path.strip_prefix("/v1/conversas/").ok_or_else(not_found)?;
    if !valid_id(id) || !query.is_empty() {
        return Err(Reply::invalid());
    }

    match request.method {
        "GET" => {
            let conversation = db::get(db, id)
                .map_err(database_error)?
                .ok_or_else(not_found)?;
            Ok(Reply::json(200, conversation))
        }
        "PUT" => put(db, id, request),
        "DELETE" => {
            db::delete(db, id).map_err(database_error)?;
            Ok(Reply::empty(204))
        }
        _ => Err(method_not_allowed()),
    }
}

fn valid_host(value: &[u8]) -> bool {
    let Ok(value) = std::str::from_utf8(value) else {
        return false;
    };
    let (host, port) = match value.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (value, None),
    };
    (host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1")
        && port.map_or(true, |port| {
            !port.is_empty()
                && port.bytes().all(|byte| byte.is_ascii_digit())
                && port.parse::<u16>().is_ok()
        })
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

#[derive(Serialize)]
struct Page {
    itens: Vec<db::Summary>,
    proximo: Option<String>,
}

fn list(db: &Connection, query: &str) -> Result<Reply, Reply> {
    let mut limit = None;
    let mut before = None;
    if !query.is_empty() {
        for argument in query.split('&') {
            let (key, value) = argument.split_once('=').ok_or_else(Reply::invalid)?;
            match key {
                "limite" if limit.is_none() => {
                    if !value.bytes().all(|byte| byte.is_ascii_digit()) {
                        return Err(Reply::invalid());
                    }
                    let size = value.parse::<usize>().map_err(|_| Reply::invalid())?;
                    if !(1..=100).contains(&size) {
                        return Err(Reply::invalid());
                    }
                    limit = Some(size);
                }
                "antes" if before.is_none() => {
                    before = Some(decode_cursor(value).ok_or_else(Reply::invalid)?);
                }
                _ => return Err(Reply::invalid()),
            }
        }
    }
    let limit = limit.unwrap_or(50);
    let cursor = before
        .as_ref()
        .map(|(time, id)| (time.as_str(), id.as_str()));
    let mut items = db::list(db, limit + 1, cursor).map_err(database_error)?;
    let next = if items.len() > limit {
        items.pop();
        items
            .last()
            .map(|last| URL_SAFE_NO_PAD.encode(format!("{}:{}", last.atualizada_em, last.id)))
    } else {
        None
    };
    Ok(Reply::json(
        200,
        Page {
            itens: items,
            proximo: next,
        },
    ))
}

fn decode_cursor(cursor: &str) -> Option<(String, String)> {
    // 24 timestamp bytes + separator + 36 UUID bytes, base64url without padding.
    if cursor.len() != 82 {
        return None;
    }
    let decoded = String::from_utf8(URL_SAFE_NO_PAD.decode(cursor).ok()?).ok()?;
    let (time, id) = decoded.rsplit_once(':')?;
    let date = DateTime::parse_from_rfc3339(time).ok()?.with_timezone(&Utc);
    if time.len() != 24
        || date.to_rfc3339_opts(SecondsFormat::Millis, true) != time
        || !valid_id(id)
    {
        return None;
    }
    Some((time.to_owned(), id.to_owned()))
}

fn vault(db: &Connection, request: &mut Request<'_, '_>) -> Result<Reply, Reply> {
    match request.method {
        "GET" => Ok(Reply::json(200, db::vault(db).map_err(database_error)?)),
        "PUT" => {
            require_json(request)?;
            let bytes = request.body()?;
            let snapshot: db::Vault =
                serde_json::from_slice(&bytes).map_err(|_| Reply::invalid())?;
            if snapshot.version < 0 {
                return Err(Reply::invalid());
            }
            if snapshot.block.len() > 256 * 1024 {
                return Err(Reply::error(
                    413,
                    "corpo_excedido",
                    "O bloco excede 256 KiB.",
                ));
            }
            if !db::save_vault(db, &snapshot).map_err(database_error)? {
                return Err(Reply::error(
                    409,
                    "revisao_divergente",
                    "A versão informada não é a atual.",
                ));
            }
            Ok(Reply::json(
                200,
                serde_json::json!({ "version": snapshot.version + 1 }),
            ))
        }
        _ => Err(method_not_allowed()),
    }
}

fn require_json(request: &Request<'_, '_>) -> Result<(), Reply> {
    let content_type = request
        .header("Content-Type")?
        .and_then(|value| std::str::from_utf8(value).ok())
        .and_then(|value| value.split(';').next());
    if !content_type.is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json")) {
        return Err(Reply::error(
            415,
            "tipo_invalido",
            "Use Content-Type: application/json.",
        ));
    }

    Ok(())
}

fn put(db: &mut Connection, id: &str, request: &mut Request<'_, '_>) -> Result<Reply, Reply> {
    require_json(request)?;
    let bytes = request.body()?;
    let body: db::Put<'_> = serde_json::from_slice(&bytes).map_err(|_| Reply::invalid())?;
    if body.revisao < 0
        || !(1..=200).contains(&body.titulo.chars().count())
        || body.projeto.chars().count() > 200
        || !body.conteudo.get().starts_with('{')
    {
        return Err(Reply::invalid());
    }

    serde_json::from_str::<json::Checked>(body.conteudo.get()).map_err(|_| Reply::invalid())?;

    match db::put(db, id, body).map_err(database_error)? {
        db::PutResult::Saved(saved) => Ok(Reply::json(200, saved)),
        db::PutResult::Missing => Err(not_found()),
        db::PutResult::Conflict(revisao) => Err(Reply::json(
            409,
            serde_json::json!({
                "erro": "revisao_divergente",
                "mensagem": "A revisão informada não é a atual.",
                "revisao": revisao,
            }),
        )),
    }
}

fn not_found() -> Reply {
    Reply::error(404, "nao_encontrado", "Recurso não encontrado.")
}

fn method_not_allowed() -> Reply {
    Reply::error(405, "metodo_invalido", "Método não permitido.")
}

fn database_error(_: rusqlite::Error) -> Reply {
    Reply::error(500, "interno", "Falha interna.")
}
