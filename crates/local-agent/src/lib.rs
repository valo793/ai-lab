use serde::Serialize;
use serde_json::Value;

pub mod analyst;
pub mod attachments;
pub mod audit;
pub mod changes;
pub mod conversations;
pub mod data;
pub mod model;
pub mod paths;
pub mod processes;
pub mod session;
pub mod tools;
pub mod tunnels;

mod agent;
mod context;
mod secrets;

pub use context::Turn;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Serialize)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}

impl Error {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn response(&self) -> Value {
        serde_json::json!({"ok": false, "error": self})
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        let code = if error.kind() == std::io::ErrorKind::NotFound {
            "not_found"
        } else {
            "io"
        };
        Self::new(code, error.to_string())
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for Error {}
