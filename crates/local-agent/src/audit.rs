use crate::{paths::Root, Error, Result};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

pub struct Audit {
    file: Mutex<fs::File>,
    directory: PathBuf,
}

impl Audit {
    pub fn open(root: Option<&Root>, directory: &Path) -> Result<Self> {
        let directory = fs::canonicalize(directory)?;
        Self::check_root(&directory, root)?;
        let file = tempfile::Builder::new()
            .prefix("local-agent-")
            .suffix(".jsonl")
            .tempfile_in(&directory)?;
        let (file, _) = file.keep().map_err(|e| e.error)?;
        Ok(Self {
            file: Mutex::new(file),
            directory,
        })
    }

    pub(crate) fn check_project(&self, root: &Root) -> Result<()> {
        Self::check_root(&self.directory, Some(root))
    }

    fn check_root(directory: &Path, root: Option<&Root>) -> Result<()> {
        if root.is_some_and(|root| directory.starts_with(root.path())) {
            return Err(Error::new(
                "outside_root",
                "A auditoria deve ficar fora do projeto",
            ));
        }
        Ok(())
    }

    pub fn record(
        &self,
        tool: &str,
        path: Option<&str>,
        decision: &str,
        code: &str,
        duration_ms: u128,
    ) -> Result<()> {
        let mut file = self
            .file
            .lock()
            .map_err(|_| Error::new("io", "Auditoria indisponível"))?;
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        writeln!(
            file,
            "{}",
            json!({
                "timestamp_ms": timestamp_ms, "tool": tool, "path": path,
                "decision": decision, "code": code, "duration_ms": duration_ms
            })
        )?;
        Ok(())
    }
}
