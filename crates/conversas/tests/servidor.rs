use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Barrier};
use std::thread::{self, JoinHandle};
use std::time::Duration;
#[cfg(target_os = "linux")]
use std::time::Instant;

use serde_json::{json, Value};
use tempfile::tempdir;

const A: &str = "00000000-0000-4000-8000-000000000001";
const B: &str = "00000000-0000-4000-8000-000000000002";
const C: &str = "00000000-0000-4000-8000-000000000003";
const AUTH: &[(&str, &str)] = &[("Host", "localhost:8080"), ("X-AI-Lab", "1")];

struct Server {
    address: SocketAddr,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<Result<(), conversas::ServeError>>>,
}

impl Server {
    fn start(path: &Path) -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&stop);
        let path = path.to_owned();
        let thread = thread::spawn(move || conversas::serve(listener, &path, &flag));
        let server = Self {
            address,
            stop,
            thread: Some(thread),
        };
        assert_eq!(server.request("GET", "/health", None).status, 200);
        server
    }

    fn request(&self, method: &str, path: &str, body: Option<&str>) -> Response {
        request(self.address, method, path, AUTH, body)
    }

    fn close(mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.thread.take().unwrap().join().unwrap().unwrap();
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct Response {
    status: u16,
    body: Vec<u8>,
}

impl Response {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}

fn response(mut socket: TcpStream) -> Response {
    let mut raw = Vec::new();
    socket.read_to_end(&mut raw).unwrap();
    let split = raw.windows(4).position(|part| part == b"\r\n\r\n").unwrap();
    let header = std::str::from_utf8(&raw[..split]).unwrap();
    let mut lines = header.lines();
    let status = lines
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse()
        .unwrap();
    let headers: Vec<_> = lines.map(str::to_ascii_lowercase).collect();
    assert!(headers.iter().any(|line| line == "cache-control: no-store"));
    assert!(!headers
        .iter()
        .any(|line| line.starts_with("access-control-")));
    Response {
        status,
        body: raw[split + 4..].to_vec(),
    }
}

fn connect(address: SocketAddr) -> TcpStream {
    let socket = TcpStream::connect(address).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(8)))
        .unwrap();
    socket
        .set_write_timeout(Some(Duration::from_secs(8)))
        .unwrap();
    socket
}

fn raw(address: SocketAddr, message: &[u8]) -> Response {
    let mut socket = connect(address);
    socket.write_all(message).unwrap();
    response(socket)
}

fn request(
    address: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&str>,
) -> Response {
    let mut message = format!("{method} {path} HTTP/1.1\r\n");
    for (name, value) in headers {
        message.push_str(&format!("{name}: {value}\r\n"));
    }
    if let Some(body) = body {
        message.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        ));
    }
    message.push_str("\r\n");
    if let Some(body) = body {
        message.push_str(body);
    }
    raw(address, message.as_bytes())
}

fn path(id: &str) -> String {
    format!("/v1/conversas/{id}")
}

fn body(revision: i64, title: &str) -> String {
    json!({"titulo":title,"projeto":"","revisao":revision,"conteudo":{"msgs":[{"texto":"teste"}]}})
        .to_string()
}

#[test]
fn guarda_conversa_sem_pasta() {
    let dir = tempdir().unwrap();
    let server = Server::start(&dir.path().join("test.sqlite"));
    let path = path(A);
    let body = json!({
        "titulo": "Uma pergunta",
        "projeto": "Conversa",
        "revisao": 0,
        "conteudo": {"versao": 1, "raiz": "", "eventos": []}
    })
    .to_string();
    assert_eq!(server.request("PUT", &path, Some(&body)).status, 200);
    let saved = server.request("GET", &path, None).json();
    assert_eq!(saved["projeto"], "Conversa");
    assert_eq!(saved["conteudo"]["raiz"], "");
}

#[test]
fn crud_revisao_repeticao_e_exclusao() {
    let dir = tempdir().unwrap();
    let server = Server::start(&dir.path().join("test.sqlite"));
    let path = path(A);
    assert_eq!(server.request("GET", &path, None).status, 404);

    let initial = body(0, "Primeira");
    let created = server.request("PUT", &path, Some(&initial));
    assert_eq!(created.status, 200);
    let created = created.json();
    assert_eq!(created["revisao"], 1);
    let timestamp = created["atualizada_em"].as_str().unwrap();
    assert_eq!(timestamp.len(), 24);
    assert!(timestamp.ends_with('Z'));
    chrono::DateTime::parse_from_rfc3339(timestamp).unwrap();

    let retry = server.request("PUT", &path, Some(&initial));
    assert_eq!(retry.status, 200);
    assert_eq!(retry.json(), created);
    let conflict = server.request("PUT", &path, Some(&body(0, "Outro")));
    assert_eq!(conflict.status, 409);
    assert_eq!(conflict.json()["revisao"], 1);

    let update = body(1, "Segunda");
    let updated = server.request("PUT", &path, Some(&update));
    assert_eq!(updated.status, 200);
    assert_eq!(updated.json()["revisao"], 2);
    let retry = server.request("PUT", &path, Some(&update));
    assert_eq!(retry.status, 200);
    assert_eq!(retry.json(), updated.json());
    assert_eq!(server.request("PUT", &path, Some(&initial)).status, 409);

    let item = server.request("GET", &path, None).json();
    assert_eq!(item["id"], A);
    assert_eq!(item["titulo"], "Segunda");
    assert_eq!(item["projeto"], "");
    assert_eq!(item["criada_em"], created["atualizada_em"]);
    assert_eq!(item["atualizada_em"], updated.json()["atualizada_em"]);
    assert_eq!(item["revisao"], 2);
    assert_eq!(item["conteudo"]["msgs"][0]["texto"], "teste");

    for _ in 0..2 {
        let deleted = server.request("DELETE", &path, None);
        assert_eq!(deleted.status, 204);
        assert!(deleted.body.is_empty());
    }
    assert_eq!(server.request("GET", &path, None).status, 404);
    assert_eq!(
        server
            .request("PUT", &path, Some(&body(2, "Apagada")))
            .status,
        404
    );
    server.close();
}

#[test]
fn pagina_estavel_e_reinicio() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("test.sqlite");
    let server = Server::start(&file);
    for id in [A, B, C] {
        assert_eq!(
            server.request("PUT", &path(id), Some(&body(0, id))).status,
            200
        );
    }
    server.close();
    let wal = file.with_extension("sqlite-wal");
    assert!(std::fs::metadata(wal).map_or(true, |meta| meta.len() == 0));

    // Fix timestamps to force an exact tie, independent of request timings.
    let db = rusqlite::Connection::open(&file).unwrap();
    db.execute(
        "UPDATE conversas SET atualizada_em = '2026-01-01T00:00:00.000Z'",
        [],
    )
    .unwrap();
    drop(db);
    let server = Server::start(&file);
    let first = server.request("GET", "/v1/conversas?limite=2", None).json();
    assert_eq!(first["itens"].as_array().unwrap().len(), 2);
    assert_eq!(first["itens"][0]["id"], C);
    assert_eq!(first["itens"][1]["id"], B);
    assert!(first["itens"][0].get("conteudo").is_none());
    let cursor = first["proximo"].as_str().unwrap();
    let next = server
        .request(
            "GET",
            &format!("/v1/conversas?limite=2&antes={cursor}"),
            None,
        )
        .json();
    assert_eq!(next["itens"].as_array().unwrap().len(), 1);
    assert_eq!(next["itens"][0]["id"], A);
    assert!(next["proximo"].is_null());
    assert_eq!(
        server.request("GET", &path(A), None).json()["conteudo"]["msgs"][0]["texto"],
        "teste"
    );
    server.close();
}

#[test]
fn validacao_e_limites() {
    let dir = tempdir().unwrap();
    let server = Server::start(&dir.path().join("test.sqlite"));
    for query in [
        "limite=0",
        "limite=101",
        "limite=-1",
        "antes=invalido",
        "limite=2&limite=3",
    ] {
        assert_eq!(
            server
                .request("GET", &format!("/v1/conversas?{query}"), None)
                .status,
            400
        );
    }
    assert_eq!(
        server
            .request("GET", "/v1/conversas?limite=100", None)
            .status,
        200
    );
    assert_eq!(
        server
            .request("GET", &path("AAAAAAAA-0000-4000-8000-000000000001"), None)
            .status,
        400
    );

    let path = path(A);
    for bad in [
        body(0, ""),
        body(0, &"á".repeat(201)),
        body(-1, "teste"),
        json!({"titulo":"t","projeto":"á".repeat(201),"revisao":0,"conteudo":{}}).to_string(),
        r#"{"titulo":"t","projeto":"","revisao":0,"conteudo":[]}"#.to_owned(),
        r#"{"titulo":"t","projeto":"","revisao":0,"conteudo":{"x":"\uD800"}}"#.to_owned(),
        r#"{"titulo":"t","projeto":"","revisao":0,"conteudo":{},"extra":0}"#.to_owned(),
        r#"{"titulo":"t","projeto":"","revisao":0,"conteudo":{},"titulo":"s"}"#.to_owned(),
        "{} {}".to_owned(),
    ] {
        assert_eq!(
            server.request("PUT", &path, Some(&bad)).status,
            400,
            "{bad}"
        );
    }

    assert_eq!(server.request("PUT", &path, None).status, 415);
    let headers = format!(
        "PUT {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-AI-Lab: 1\r\nContent-Type: application/json\r\n"
    );
    // Both requests omit the oversized body. A response can only arrive
    // promptly if the server rejects the size announced in the framing.
    for oversized in [
        "Content-Length: 8388609\r\n\r\n",
        "Transfer-Encoding: chunked\r\n\r\n800001\r\n",
    ] {
        assert_eq!(
            raw(server.address, format!("{headers}{oversized}").as_bytes()).status,
            413
        );
    }

    let mut max = body(0, &"á".repeat(200));
    max.extend(std::iter::repeat(' ').take(8 * 1024 * 1024 - max.len()));
    assert_eq!(server.request("PUT", &path, Some(&max)).status, 200);
    let change = body(1, "Chunked");
    let chunked = format!(
        "{headers}Transfer-Encoding: chunked\r\n\r\n{:x}\r\n{change}\r\n0\r\n\r\n",
        change.len()
    );
    assert_eq!(raw(server.address, chunked.as_bytes()).status, 200);
    server.close();
}

#[test]
fn host_cabecalho_e_cliente_lento() {
    let dir = tempdir().unwrap();
    let server = Server::start(&dir.path().join("test.sqlite"));
    let address = server.address;
    for host in ["localhost", "LOCALHOST:8080", "127.0.0.1", "127.0.0.1:8080"] {
        let health = request(address, "GET", "/health", &[("Host", host)], None);
        assert_eq!(health.status, 200);
        assert_eq!(health.body, b"ok");
    }
    for host in [
        "localhost.example",
        "127.0.0.2",
        "localhost:",
        "localhost:abc",
    ] {
        assert_eq!(
            request(address, "GET", "/health", &[("Host", host)], None).status,
            403
        );
    }
    assert_eq!(request(address, "GET", "/health", &[], None).status, 403);
    let duplicate = [("Host", "localhost"), ("Host", "localhost")];
    assert_eq!(
        request(address, "GET", "/health", &duplicate, None).status,
        403
    );
    for value in [None, Some("0")] {
        let mut headers = vec![("Host", "localhost")];
        if let Some(value) = value {
            headers.push(("X-AI-Lab", value));
        }
        assert_eq!(
            request(address, "GET", "/v1/conversas", &headers, None).status,
            403
        );
    }
    assert_eq!(server.request("OPTIONS", "/v1/conversas", None).status, 405);
    let mut slow = connect(address);
    slow.write_all(b"GET /health HTTP/1.1\r\nHost: local")
        .unwrap();
    assert_eq!(server.request("GET", "/health", None).status, 200);
    assert_eq!(response(slow).status, 408);
    let mut dropped = connect(address);
    dropped.write_all(b"GET /health HTTP/1.1\r\n").unwrap();
    drop(dropped);
    assert_eq!(server.request("GET", "/health", None).status, 200);
    server.close();
}

#[test]
fn gravacoes_concorrentes() {
    let dir = tempdir().unwrap();
    let server = Server::start(&dir.path().join("test.sqlite"));
    let address = server.address;
    let barrier = Arc::new(Barrier::new(4));

    let results = thread::scope(|scope| {
        let handles: Vec<_> = [(A, "a1"), (A, "a2"), (B, "b"), (C, "c")]
            .into_iter()
            .map(|(id, title)| {
                let barrier = Arc::clone(&barrier);
                scope.spawn(move || {
                    barrier.wait();
                    let result = request(address, "PUT", &path(id), AUTH, Some(&body(0, title)));
                    (id, result.status, result.json()["revisao"].as_i64())
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(
        results
            .iter()
            .filter(|(_, status, _)| *status == 200)
            .count(),
        3
    );
    assert_eq!(
        results
            .iter()
            .filter(|(id, status, rev)| *id == A && *status == 409 && *rev == Some(1))
            .count(),
        1
    );
    for id in [A, B, C] {
        assert_eq!(server.request("GET", &path(id), None).json()["revisao"], 1);
    }
    server.close();
}

#[test]
fn recusa_esquema_mais_novo() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("test.sqlite");
    let db = rusqlite::Connection::open(&file).unwrap();
    db.pragma_update(None, "user_version", 100).unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    assert!(matches!(
        conversas::serve(listener, &file, &AtomicBool::new(false)),
        Err(conversas::ServeError::Database(_))
    ));
    let version: i64 = db
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(version, 100);
}

#[cfg(target_os = "linux")]
#[test]
fn sigterm_encerra_binario_com_codigo_zero() {
    use std::process::{Command, Stdio};

    struct Child(std::process::Child);
    impl Drop for Child {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let dir = tempdir().unwrap();
    let file = dir.path().join("test.sqlite");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let mut child = Child(
        Command::new(env!("CARGO_BIN_EXE_ai-lab-conversas"))
            .env("CONVERSAS_ENDERECO", address.to_string())
            .env("CONVERSAS_BANCO", &file)
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );

    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        assert!(child.0.try_wait().unwrap().is_none());
        if let Ok(mut socket) = TcpStream::connect(address) {
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            socket
                .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n")
                .unwrap();
            assert_eq!(response(socket).status, 200);
            break;
        }
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        request(address, "PUT", &path(A), AUTH, Some(&body(0, "teste"))).status,
        200
    );
    let mut slow = connect(address);
    slow.write_all(b"GET /health HTTP/1.1\r\n").unwrap();
    assert!(Command::new("kill")
        .args(["-TERM", &child.0.id().to_string()])
        .status()
        .unwrap()
        .success());
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if let Some(status) = child.0.try_wait().unwrap() {
            assert_eq!(status.code(), Some(0));
            break;
        }
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(20));
    }
    let wal = file.with_extension("sqlite-wal");
    assert!(std::fs::metadata(wal).map_or(true, |meta| meta.len() == 0));
}

#[test]
fn cofre_preserva_banco_anterior_e_recusa_versao_antiga() {
    let temp = tempdir().unwrap();
    let path = temp.path().join("anterior.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TABLE conversas (
            id TEXT PRIMARY KEY NOT NULL, titulo TEXT NOT NULL, projeto TEXT NOT NULL,
            criada_em TEXT NOT NULL, atualizada_em TEXT NOT NULL, revisao INTEGER NOT NULL,
            conteudo TEXT NOT NULL
        );
        CREATE INDEX conversas_ordem ON conversas (atualizada_em DESC, id DESC);
        INSERT INTO conversas VALUES (
            '00000000-0000-4000-8000-000000000001', 'Anterior', 'projeto',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 1, '{}'
        );
        PRAGMA user_version=1;",
    )
    .unwrap();
    drop(db);
    let server = Server::start(&path);
    assert_eq!(
        server
            .request("GET", &format!("/v1/conversas/{A}"), None)
            .status,
        200
    );
    assert_eq!(
        server.request("GET", "/cofre", None).json(),
        json!({ "version": 0, "block": "" })
    );
    let headers = [AUTH[0], AUTH[1], ("Origin", "https://example.test")];
    assert_eq!(
        request(server.address, "GET", "/cofre", &headers, None).status,
        403
    );
    let put = |version, block: &str| {
        let body = json!({ "version": version, "block": block }).to_string();
        server.request("PUT", "/cofre", Some(&body))
    };
    assert_eq!(put(0, "bloco-opaco").status, 200);
    assert_eq!(put(0, "versão-antiga").status, 409);
    assert_eq!(put(1, &"x".repeat(256 * 1024 + 1)).status, 413);
    assert_eq!(
        server.request("GET", "/cofre", None).json(),
        json!({ "version": 1, "block": "bloco-opaco" })
    );
    drop(server);
    let db = rusqlite::Connection::open(&path).unwrap();
    let version: i64 = db
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(
        version, 1,
        "a versão anterior precisa continuar abrindo o banco"
    );
    drop(db);
    let server = Server::start(&path);
    assert_eq!(
        server.request("GET", "/cofre", None).json(),
        json!({ "version": 1, "block": "bloco-opaco" })
    );
}
