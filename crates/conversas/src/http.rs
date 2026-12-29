use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tiny_http::{HTTPVersion, Header, Response};

pub const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_HEADERS: usize = 16 * 1024;
const MAX_CHUNK_LINE: usize = 1024;

pub struct Reply {
    status: u16,
    mime: &'static str,
    body: Vec<u8>,
}

impl Reply {
    pub fn empty(status: u16) -> Self {
        Self::text(status, &[])
    }

    pub fn text(status: u16, body: &[u8]) -> Self {
        Self {
            status,
            mime: "text/plain; charset=utf-8",
            body: body.to_vec(),
        }
    }

    pub fn json(status: u16, value: impl Serialize) -> Self {
        match serde_json::to_vec(&value) {
            Ok(body) => Self {
                status,
                mime: "application/json",
                body,
            },
            Err(_) => Self {
                status: 500,
                mime: "application/json",
                body: br#"{"erro":"interno","mensagem":"Falha interna."}"#.to_vec(),
            },
        }
    }

    pub fn error(status: u16, code: &'static str, message: &'static str) -> Self {
        Self::json(
            status,
            serde_json::json!({"erro": code, "mensagem": message}),
        )
    }

    pub fn invalid() -> Self {
        Self::error(400, "requisicao_invalida", "Requisição inválida.")
    }

    fn too_large() -> Self {
        Self::error(413, "corpo_excedido", "O corpo excede 8 MiB.")
    }

    fn read_error(error: io::Error) -> Self {
        if timed_out(&error) {
            return Self::error(408, "tempo_esgotado", "Tempo de leitura esgotado.");
        }
        Self::invalid()
    }

    fn send(self, socket: &mut TimedSocket<'_>, head: bool) -> io::Result<()> {
        socket.deadline = Instant::now() + Duration::from_secs(10);
        let mut response = Response::from_data(self.body)
            .with_status_code(self.status)
            .with_header(header("Cache-Control", "no-store"));
        if self.status != 204 {
            response.add_header(header("Content-Type", self.mime));
        }
        // One request per connection. HTTP/1.0 framing makes closure implicit.
        response.raw_print(&mut *socket, HTTPVersion(1, 0), &[], head, None)?;
        socket.flush()?;
        socket.stream.shutdown(Shutdown::Write)
    }
}

fn timed_out(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
    )
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("cabeçalho HTTP fixo")
}

struct TimedSocket<'a> {
    stream: TcpStream,
    deadline: Instant,
    stop: &'a AtomicBool,
}

impl TimedSocket<'_> {
    fn remaining(&self) -> io::Result<Duration> {
        if self.stop.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            Err(io::ErrorKind::TimedOut.into())
        } else {
            Ok(remaining)
        }
    }
}

impl Read for TimedSocket<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            let timeout = self.remaining()?.min(Duration::from_millis(250));
            self.stream.set_read_timeout(Some(timeout))?;
            match self.stream.read(buf) {
                Err(error) if timed_out(&error) => continue,
                result => return result,
            }
        }
    }
}

impl Write for TimedSocket<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        loop {
            let timeout = self.remaining()?.min(Duration::from_millis(250));
            self.stream.set_write_timeout(Some(timeout))?;
            match self.stream.write(buf) {
                Err(error) if timed_out(&error) => continue,
                result => return result,
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

pub struct Request<'a, 'socket> {
    pub method: &'a str,
    pub target: &'a str,
    headers: &'a [httparse::Header<'a>],
    reader: &'a mut BufReader<TimedSocket<'socket>>,
}

impl Request<'_, '_> {
    pub fn header(&self, name: &str) -> Result<Option<&[u8]>, Reply> {
        let mut values = self
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case(name));
        let value = values.next().map(|h| h.value);
        if values.next().is_some() {
            return Err(Reply::invalid());
        }
        Ok(value)
    }

    pub fn body(&mut self) -> Result<Vec<u8>, Reply> {
        let length = self.header("Content-Length")?;
        let transfer = self.header("Transfer-Encoding")?;
        let chunked = transfer.is_some_and(|value| value.eq_ignore_ascii_case(b"chunked"));
        if transfer.is_some() && (!chunked || length.is_some()) {
            return Err(Reply::invalid());
        }

        let length = match length {
            Some(value) if !value.is_empty() && value.iter().all(u8::is_ascii_digit) => {
                let value = std::str::from_utf8(value).map_err(|_| Reply::invalid())?;
                let length = value.parse::<usize>().map_err(|_| Reply::too_large())?;
                if length > MAX_BODY {
                    return Err(Reply::too_large());
                }
                length
            }
            Some(_) => return Err(Reply::invalid()),
            None => 0,
        };

        let expect_continue = match self.header("Expect")? {
            None => false,
            Some(value) if value.eq_ignore_ascii_case(b"100-continue") => true,
            Some(_) => {
                return Err(Reply::error(
                    417,
                    "expectativa_invalida",
                    "Cabeçalho Expect inválido.",
                ));
            }
        };

        self.reader.get_mut().deadline = Instant::now() + Duration::from_secs(15);
        if expect_continue && (length > 0 || chunked) {
            self.reader
                .get_mut()
                .write_all(b"HTTP/1.1 100 Continue\r\nCache-Control: no-store\r\n\r\n")
                .map_err(Reply::read_error)?;
        }
        if chunked {
            return read_chunks(self.reader);
        }
        let mut body = Vec::new();
        read_bytes(self.reader, &mut body, length)?;
        Ok(body)
    }
}

fn read_bytes(reader: &mut impl Read, body: &mut Vec<u8>, length: usize) -> Result<(), Reply> {
    let read = reader
        .take(length as u64)
        .read_to_end(body)
        .map_err(Reply::read_error)?;
    if read != length {
        return Err(Reply::invalid());
    }
    Ok(())
}

fn read_chunks(reader: &mut impl BufRead) -> Result<Vec<u8>, Reply> {
    let mut body = Vec::new();
    let mut line = Vec::new();
    loop {
        bounded_line(reader, &mut line, MAX_CHUNK_LINE)?;
        let size = line[..line.len() - 2]
            .split(|byte| *byte == b';')
            .next()
            .unwrap_or_default();
        if size.is_empty() || !size.iter().all(u8::is_ascii_hexdigit) {
            return Err(Reply::invalid());
        }
        let size = std::str::from_utf8(size).map_err(|_| Reply::invalid())?;
        let size = usize::from_str_radix(size, 16).map_err(|_| Reply::too_large())?;
        if size > MAX_BODY - body.len() {
            return Err(Reply::too_large());
        }
        if size == 0 {
            let mut remaining = MAX_HEADERS;
            loop {
                bounded_line(reader, &mut line, remaining)?;
                remaining -= line.len();
                if line == b"\r\n" {
                    return Ok(body);
                }
            }
        }
        read_bytes(reader, &mut body, size)?;
        let mut end = [0; 2];
        reader.read_exact(&mut end).map_err(Reply::read_error)?;
        if end != *b"\r\n" {
            return Err(Reply::invalid());
        }
    }
}

fn bounded_line(reader: &mut impl BufRead, line: &mut Vec<u8>, limit: usize) -> Result<(), Reply> {
    line.clear();
    reader
        .take(limit as u64)
        .read_until(b'\n', line)
        .map_err(Reply::read_error)?;
    if !line.ends_with(b"\r\n") {
        return Err(Reply::invalid());
    }
    Ok(())
}

pub fn serve_connection(
    stream: TcpStream,
    stop: &AtomicBool,
    route: impl FnOnce(Request<'_, '_>) -> Reply,
) -> io::Result<()> {
    let mut reader = BufReader::new(TimedSocket {
        stream,
        deadline: Instant::now() + Duration::from_secs(3),
        stop,
    });
    let mut head = false;
    let reply = (|| {
        let mut data = Vec::new();
        let mut line = Vec::new();
        loop {
            bounded_line(&mut reader, &mut line, MAX_HEADERS - data.len())?;
            data.extend_from_slice(&line);
            if line == b"\r\n" {
                break;
            }
        }
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut parsed = httparse::Request::new(&mut headers);
        if !matches!(parsed.parse(&data), Ok(httparse::Status::Complete(size)) if size == data.len()) {
            return Err(Reply::invalid());
        }
        let method = parsed.method.ok_or_else(Reply::invalid)?;
        let target = parsed.path.ok_or_else(Reply::invalid)?;
        head = method == "HEAD";
        Ok(route(Request {
            method,
            target,
            headers: parsed.headers,
            reader: &mut reader,
        }))
    })()
    .unwrap_or_else(|reply| reply);
    reply.send(reader.get_mut(), head)
}
