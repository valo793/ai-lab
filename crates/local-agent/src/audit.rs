use crate::{paths::Root, Error, Result};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

pub struct Audit(Mutex<fs::File>);

impl Audit {
    pub fn open(root: &Root, directory: &Path) -> Result<Self> {
        let directory = fs::canonicalize(directory)?;
        if directory.starts_with(root.path()) {
            return Err(Error::new(
                "outside_root",
                "A auditoria deve ficar fora do projeto",
            ));
        }
        let file = tempfile::Builder::new()
            .prefix("local-agent-")
            .suffix(".jsonl")
            .tempfile_in(directory)?;
        let (file, _) = file.keep().map_err(|e| e.error)?;
        Ok(Self(Mutex::new(file)))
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
            .0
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
