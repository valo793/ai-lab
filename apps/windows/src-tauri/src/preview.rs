use crate::{lock, missing, App, Reply};
use local_agent::{changes, Error};
use serde::Serialize;
use std::collections::HashMap;
use tauri::{
    http::{Method, Request, Response},
    Manager, State,
};

// Inline scripts run because generated pages usually are one file. The sandbox, not this policy,
// keeps them away from the app; this policy keeps them away from the network.
const ORIGIN: &str = "http://previa.localhost";
const CSP: &str = "default-src 'none'; script-src http://previa.localhost 'unsafe-inline'; style-src http://previa.localhost 'unsafe-inline'; img-src http://previa.localhost data: blob:; font-src http://previa.localhost data:; media-src http://previa.localhost data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; worker-src 'none'; sandbox allow-scripts";

/// On Windows, Tauri's own scripts and its key also reach embedded pages, and no policy covers WebRTC.
/// This runs in every frame before the page does and takes both away from anything that is not the app.
const LOCKDOWN: &str = r#"if (window !== window.top) {
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport'])
    Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
  Object.defineProperty(window, 'chrome', { value: undefined, configurable: false, writable: false });
}"#;

pub fn lockdown() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("previa")
        .js_init_script_on_all_frames(LOCKDOWN)
        .build()
}

#[derive(Default)]
pub struct Previews(HashMap<String, String>);

impl Previews {
    pub fn close_session(&mut self, id: &str) {
        self.0.retain(|_, session| session != id);
    }
}

#[derive(Serialize)]
pub struct Preview {
    token: String,
    url: String,
}

fn token() -> local_agent::Result<String> {
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        extern "system" {
            fn BCryptGenRandom(
                algorithm: *mut std::ffi::c_void,
                buffer: *mut u8,
                size: u32,
                flags: u32,
            ) -> i32;
        }
        let mut bytes = [0u8; 24];
        // BCRYPT_USE_SYSTEM_PREFERRED_RNG accepts a null algorithm handle.
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                2,
            )
        };
        if status == 0 {
            return Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect());
        }
    }
    Err(Error::new("io", "Não foi possível criar o acesso à prévia"))
}

#[tauri::command(rename_all = "snake_case")]
pub fn read_code(state: State<'_, App>, session_id: String, path: String) -> Reply<String> {
    let sessions = lock(&state.sessions);
    let session = sessions.get(&session_id).ok_or_else(missing)?;
    let bytes = changes::read_project_file_up_to(session.require_root()?, &path, 512 * 1024)?;
    Ok(changes::as_text(&bytes)?.to_owned())
}

#[tauri::command(rename_all = "snake_case")]
pub fn open_preview(state: State<'_, App>, session_id: String, path: String) -> Reply<Preview> {
    let sessions = lock(&state.sessions);
    let session = sessions.get(&session_id).ok_or_else(missing)?;
    if !matches!(
        mime(&path),
        Some(
            "text/html; charset=utf-8"
                | "image/svg+xml"
                | "image/png"
                | "image/jpeg"
                | "image/gif"
                | "image/webp"
        )
    ) {
        return Err(missing());
    }
    changes::read_project_file_up_to(session.require_root()?, &path, 16 * 1024 * 1024)?;
    let token = token()?;
    let url = format!("{ORIGIN}/{token}/{}", encode_path(&path));
    lock(&state.previews).0.insert(token.clone(), session_id);
    Ok(Preview { token, url })
}

#[tauri::command]
pub fn close_preview(state: State<'_, App>, token: String) {
    lock(&state.previews).0.remove(&token);
}

fn encode_path(path: &str) -> String {
    path.bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || b"/-._".contains(&byte) {
                char::from(byte).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

fn decode_path(path: &str) -> Option<String> {
    let mut decoded = Vec::with_capacity(path.len());
    let mut bytes = path.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let hi = char::from(bytes.next()?).to_digit(16)?;
            let lo = char::from(bytes.next()?).to_digit(16)?;
            let byte = (hi * 16 + lo) as u8;
            if byte == b'/' {
                return None;
            }
            decoded.push(byte);
        } else {
            decoded.push(byte);
        }
    }
    String::from_utf8(decoded).ok()
}

fn mime(path: &str) -> Option<&'static str> {
    Some(
        match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "html" | "htm" => "text/html; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "js" | "mjs" => "text/javascript; charset=utf-8",
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "ico" => "image/x-icon",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            _ => return None,
        },
    )
}

pub fn serve(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    respond(&context.app_handle().state::<App>(), request)
}

fn respond(state: &App, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let result = || {
        let (token, path) = request.uri().path().strip_prefix('/')?.split_once('/')?;
        let path = decode_path(path)?;
        let mime = mime(&path)?;
        let sessions = lock(&state.sessions);
        let previews = lock(&state.previews);
        let session = sessions.get(previews.0.get(token)?)?;
        let bytes =
            changes::read_project_file_up_to(session.root()?, &path, 16 * 1024 * 1024).ok()?;
        Some((mime, bytes))
    };
    let (status, content_type, bytes) = if request.method() != Method::GET {
        (405, "text/plain", Vec::new())
    } else if let Some((mime, bytes)) = result() {
        (200, mime, bytes)
    } else {
        (404, "text/plain", Vec::new())
    };
    Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Content-Security-Policy", CSP)
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("Cache-Control", "no-store")
        .header("Access-Control-Allow-Origin", "null")
        .body(bytes)
        .expect("cabeçalhos constantes")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn token_is_scoped_to_open_session_and_project() {
        use std::fs;
        let directory = std::env::temp_dir().join(format!("ai-lab-preview-{}", token().unwrap()));
        let root = directory.join("project");
        let audit = directory.join("audit");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::create_dir_all(&audit).unwrap();
        fs::write(
            root.join("sub/site.html"),
            "<link rel=stylesheet href=style.css>",
        )
        .unwrap();
        fs::write(root.join("sub/style.css"), "body { color: red }").unwrap();
        fs::write(root.join(".env.html"), "secret").unwrap();
        fs::write(directory.join("outside.html"), "outside").unwrap();
        fs::create_dir(root.join("folder.html")).unwrap();
        let state = App::default();
        let (session, _events) =
            local_agent::session::Session::open_session(&root, &audit).unwrap();
        let id = session.session_id().to_owned();
        lock(&state.sessions).insert(id.clone(), session);
        let first = token().unwrap();
        let second = token().unwrap();
        assert_ne!(first, second);
        lock(&state.previews).0.insert(first.clone(), id.clone());
        lock(&state.previews).0.insert(second.clone(), id.clone());
        let get = |key: &str, path| {
            respond(
                &state,
                Request::builder()
                    .uri(format!("/{key}/{path}"))
                    .body(Vec::new())
                    .unwrap(),
            )
        };
        assert_eq!(get(&first, "sub/site.html").status(), 200);
        assert_eq!(
            get(&first, "sub/style.css").headers()["content-type"],
            "text/css; charset=utf-8"
        );
        for path in [
            ".env.html",
            "%2e%2e/outside.html",
            "sub%2fsite.html",
            "folder.html",
        ] {
            assert_eq!(get(&first, path).status(), 404);
        }
        lock(&state.previews).0.remove(&first);
        assert_eq!(get(&first, "sub/site.html").status(), 404);
        lock(&state.previews).close_session(&id);
        assert_eq!(get(&second, "sub/site.html").status(), 404);
        lock(&state.sessions).clear();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn paths_and_headers() {
        assert_eq!(
            decode_path(&encode_path("pasta/Ação 1.html")).unwrap(),
            "pasta/Ação 1.html"
        );
        for encoded in ["a%2fb.html", "a/%zz.html", "a/%ff.html"] {
            assert!(decode_path(encoded).is_none());
        }
        let request = Request::builder()
            .uri("/invalido/site.html")
            .body(Vec::new())
            .unwrap();
        let response = respond(&App::default(), request);
        assert_eq!(response.status(), 404);
        assert_eq!(response.headers()["content-security-policy"], CSP);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let request = Request::builder()
            .method("POST")
            .uri("/invalido/site.html")
            .body(Vec::new())
            .unwrap();
        assert_eq!(respond(&App::default(), request).status(), 405);
    }
}
