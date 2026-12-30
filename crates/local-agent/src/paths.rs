use crate::{secrets, Error, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug)]
pub struct Root(PathBuf);

fn outside() -> Error {
    Error::new(
        "outside_root",
        "Caminho recusado. Use um caminho relativo à pasta do projeto, como src/app.js",
    )
}

fn reparse(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.file_type().is_symlink()
}

fn reserved(part: &str) -> bool {
    let stem = part
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        matches!(
            stem.strip_prefix(*prefix),
            Some("0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        )
    })
}

pub fn validate(relative: &str) -> Result<()> {
    if relative.is_empty()
        || relative.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || part.ends_with(['.', ' '])
                || part
                    .chars()
                    .any(|c| c.is_control() || "\\:*?\"<>|~".contains(c))
                || reserved(part)
        })
    {
        return Err(outside());
    }
    if secrets::blocked(relative) {
        return Err(Error::new(
            "secret_blocked",
            "Caminho omitido pela política de segredos",
        ));
    }
    Ok(())
}

impl Root {
    pub fn open(path: &Path) -> Result<Self> {
        let path = fs::canonicalize(path)?;
        #[cfg(windows)]
        {
            use std::path::{Component, Prefix};
            if !matches!(path.components().next(), Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            {
                return Err(outside());
            }
        }
        if !path.is_dir() {
            return Err(outside());
        }
        Ok(Self(path))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub(crate) fn hold_directory(&self, directory: &Path) -> Result<Vec<fs::File>> {
        if !directory.starts_with(&self.0) {
            return Err(outside());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let mut ancestors: Vec<_> = directory
                .ancestors()
                .filter(|path| path.has_root())
                .collect();
            ancestors.reverse();
            let mut handles = Vec::with_capacity(ancestors.len());
            for ancestor in ancestors {
                let file = fs::OpenOptions::new()
                    .access_mode(0x80) // FILE_READ_ATTRIBUTES
                    .share_mode(0x1 | 0x2) // FILE_SHARE_READ | FILE_SHARE_WRITE
                    .custom_flags(0x02000000 | 0x00200000) // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
                    .open(ancestor)?;
                let metadata = file.metadata()?;
                if !metadata.is_dir() || reparse(&metadata) {
                    return Err(outside());
                }
                handles.push(file);
            }
            Ok(handles)
        }
        #[cfg(not(windows))]
        Ok(Vec::new())
    }

    pub fn resolve(&self, relative: Option<&str>, missing_leaf: bool) -> Result<PathBuf> {
        if fs::canonicalize(&self.0)? != self.0 || reparse(&fs::symlink_metadata(&self.0)?) {
            return Err(outside());
        }
        let Some(relative) = relative else {
            return Ok(self.0.clone());
        };
        validate(relative)?;
        let mut parts = relative.split('/').peekable();
        let mut full = self.0.clone();
        while let Some(part) = parts.next() {
            full.push(part);
            match fs::symlink_metadata(&full) {
                Ok(meta) if reparse(&meta) => return Err(outside()),
                Ok(_) => {
                    let canonical = fs::canonicalize(&full)?;
                    let actual = canonical.strip_prefix(&self.0).map_err(|_| outside())?;
                    let actual = actual.to_str().ok_or_else(outside)?.replace('\\', "/");
                    validate(&actual)?;
                }
                Err(e)
                    if missing_leaf
                        && parts.peek().is_none()
                        && e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(full)
    }
}
