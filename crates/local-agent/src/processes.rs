use crate::{paths::Root, Error, Result};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

#[derive(Clone, Default)]
pub struct Cancellation(Arc<AtomicBool>, Arc<tokio::sync::Notify>);

impl Cancellation {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
        self.1.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    pub async fn cancelled(&self) {
        let notification = self.1.notified();
        tokio::pin!(notification);
        notification.as_mut().enable();
        if !self.is_cancelled() {
            notification.await;
        }
    }
}

fn disallowed() -> Error {
    Error::new(
        "command_not_allowed",
        "Programa indisponível ou fora da lista permitida",
    )
}

#[derive(Default)]
pub struct Programs {
    entries: HashMap<String, PathBuf>,
    npm_cli: Option<PathBuf>,
}

impl Programs {
    pub fn discover(root: &Root) -> Self {
        let mut programs = HashMap::new();
        let path = std::env::var_os("PATH").unwrap_or_default();
        for name in ["node", "npm", "cargo", "python", "git"] {
            for dir in std::env::split_paths(&path).filter(|dir| dir.is_absolute()) {
                if let Ok(path) = trusted_path(root, &dir.join(format!("{name}.exe"))) {
                    programs.insert(name.to_owned(), path);
                    break;
                }
            }
        }
        let npm_cli = programs
            .get("node")
            .and_then(|node| node.parent())
            .and_then(|dir| trusted_path(root, &dir.join("node_modules/npm/bin/npm-cli.js")).ok());
        Self {
            entries: programs,
            npm_cli,
        }
    }

    pub fn allow(&mut self, root: &Root, name: &str, executable: &Path) -> Result<()> {
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            || !executable
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Err(disallowed());
        }
        self.entries
            .insert(name.to_owned(), trusted_path(root, executable)?);
        Ok(())
    }

    pub fn command(
        &self,
        root: &Root,
        program: &str,
        mut args: Vec<String>,
        cwd: Option<String>,
        timeout_s: u64,
    ) -> Result<Command> {
        if args.iter().any(|arg| arg.contains('\0')) || !(1..=300).contains(&timeout_s) {
            return Err(Error::new(
                "invalid_arguments",
                "Argumentos ou prazo de execução inválidos",
            ));
        }
        let script = if program == "npm" && !self.entries.contains_key("npm") {
            let script = trusted_path(root, self.npm_cli.as_deref().ok_or_else(disallowed)?)?;
            if args.iter().any(|arg| {
                arg.chars()
                    .any(|c| c.is_control() || "&|<>^%!\"".contains(c))
            }) {
                return Err(disallowed());
            }
            args.insert(
                0,
                plain(&script).to_str().ok_or_else(disallowed)?.to_owned(),
            );
            Some(script)
        } else {
            None
        };
        let binary = if script.is_some() { "node" } else { program };
        let executable = trusted_path(root, self.entries.get(binary).ok_or_else(disallowed)?)?;
        if !executable
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Err(disallowed());
        }
        let resolved_cwd = root.resolve(cwd.as_deref(), false)?;
        if !resolved_cwd.is_dir() {
            return Err(Error::new("not_found", "Diretório de trabalho inválido"));
        }
        Ok(Command {
            program: plain(&executable),
            args,
            cwd: plain(&resolved_cwd),
            timeout_s,
            isolated: false,
            relative_cwd: cwd,
            script,
        })
    }
}

/// `C:\...` form of a canonical path, when Windows accepts it as an equivalent.
fn plain(path: &Path) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(short) if short.len() < 248 && short.as_bytes().get(1) == Some(&b':') => {
            PathBuf::from(short)
        }
        _ => path.to_owned(),
    }
}

fn trusted_path(root: &Root, executable: &Path) -> Result<PathBuf> {
    if !executable.is_absolute() {
        return Err(disallowed());
    }
    let path = fs::canonicalize(executable).map_err(|_| disallowed())?;
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return Err(disallowed());
        }
    }
    if path.starts_with(root.path())
        || !path.is_file()
        || path.components().any(|part| {
            part.as_os_str()
                .to_string_lossy()
                .eq_ignore_ascii_case("WindowsApps")
        })
    {
        return Err(disallowed());
    }
    Ok(path)
}

#[derive(Serialize)]
pub struct Command {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub timeout_s: u64,
    pub isolated: bool,
    #[serde(skip)]
    relative_cwd: Option<String>,
    #[serde(skip)]
    script: Option<PathBuf>,
}

impl Command {
    pub(crate) fn hold_cwd(&self, root: &Root) -> Result<Vec<fs::File>> {
        root.hold_directory(&root.resolve(self.relative_cwd.as_deref(), false)?)
    }

    pub fn recheck(&self, root: &Root) -> Result<()> {
        if plain(&trusted_path(root, &self.program)?) != self.program
            || plain(&root.resolve(self.relative_cwd.as_deref(), false)?) != self.cwd
        {
            return Err(disallowed());
        }
        if let Some(script) = &self.script {
            if trusted_path(root, script)? != *script {
                return Err(disallowed());
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct Output {
    pub exit_code: Option<u32>,
    pub duration_ms: u128,
    pub truncated: bool,
    pub timed_out: bool,
    pub cancelled: bool,
    pub stdout: String,
    pub stderr: String,
}

#[cfg(windows)]
pub(crate) mod windows;
#[cfg(windows)]
pub(crate) use windows::run;

#[cfg(not(windows))]
pub(crate) fn run(_: Command, _: Cancellation, _: bool) -> Result<Output> {
    Err(Error::new(
        "io",
        "Execução local disponível somente no Windows",
    ))
}
