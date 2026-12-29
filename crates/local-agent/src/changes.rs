use crate::{paths::Root, Error, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak},
};

const MAX_BYTES: usize = 1024 * 1024;
const CONTEXT: usize = 3;
const BOM: &[u8] = b"\xef\xbb\xbf";

type FileLocks = HashMap<PathBuf, Weak<Mutex<()>>>;
static FILE_LOCKS: OnceLock<Mutex<FileLocks>> = OnceLock::new();

fn file_lock(path: &Path) -> Result<Arc<Mutex<()>>> {
    let canonical = match fs::canonicalize(path) {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::canonicalize(path.parent().unwrap())?.join(path.file_name().unwrap())
        }
        Err(error) => return Err(error.into()),
    };
    #[cfg(windows)]
    let canonical = PathBuf::from(canonical.to_string_lossy().to_lowercase());
    let mut locks = FILE_LOCKS
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    locks.retain(|_, lock| lock.strong_count() != 0);
    if let Some(lock) = locks.get(&canonical).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(Mutex::new(()));
    locks.insert(canonical, Arc::downgrade(&lock));
    Ok(lock)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    pub old_text: String,
    pub new_text: String,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Create,
    Edit,
    Delete,
}

#[derive(Serialize)]
pub struct Preview {
    pub path: String,
    pub action: Action,
    pub diff: String,
    pub added: usize,
    pub removed: usize,
}

pub struct Change {
    pub preview: Preview,
    before: Option<Vec<u8>>,
    after: Option<Vec<u8>>,
}

pub fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn open_read(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0x1 | 0x4);
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(Error::new("outside_root", "Reparse point recusado"));
        }
    }
    if !metadata.is_file() {
        return Err(Error::new("not_text", "O caminho não é um arquivo comum"));
    }
    Ok(file)
}

fn read(file: &File) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err(Error::new("too_large", "Arquivo acima de 1 MiB"));
    }
    Ok(bytes)
}

pub fn read_bytes(path: &Path) -> Result<Vec<u8>> {
    read(&open_read(path)?)
}

pub(crate) fn read_project_file(root: &Root, relative: &str) -> Result<Vec<u8>> {
    read_project_file_up_to(root, relative, MAX_BYTES)
}

pub fn read_project_file_up_to(root: &Root, relative: &str, limit: usize) -> Result<Vec<u8>> {
    let path = root.resolve(Some(relative), false)?;
    let parent = path
        .parent()
        .ok_or_else(|| Error::new("outside_root", "Arquivo sem pasta pai"))?;
    let _directory = root.hold_directory(parent)?;
    let file = open_read(&root.resolve(Some(relative), false)?)?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(Error::new(
            "too_large",
            format!("Arquivo acima de {} KiB", limit / 1024),
        ));
    }
    Ok(bytes)
}

pub fn as_text(bytes: &[u8]) -> Result<&str> {
    let text = std::str::from_utf8(bytes.strip_prefix(BOM).unwrap_or(bytes))
        .map_err(|_| Error::new("not_text", "Arquivo sem texto UTF-8 válido"))?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
    {
        return Err(Error::new(
            "not_text",
            "Arquivo contém caracteres de controle",
        ));
    }
    Ok(text)
}

fn stale() -> Error {
    Error::new("stale_file", "O arquivo mudou desde a leitura")
}

fn original_offset(text: &str, offset: usize) -> usize {
    let bytes = text.as_bytes();
    let mut normalized = 0;
    for (index, &byte) in bytes.iter().enumerate() {
        if normalized == offset {
            return index;
        }
        if byte != b'\r' || bytes.get(index + 1) != Some(&b'\n') {
            normalized += 1;
        }
    }
    bytes.len()
}

fn crlf(text: &str) -> Option<bool> {
    text.find('\n')
        .map(|index| index > 0 && text.as_bytes()[index - 1] == b'\r')
}

fn diff(path: &str, before: Option<&str>, after: Option<&str>) -> (String, usize, usize) {
    let old: Vec<_> = before.unwrap_or("").split_inclusive('\n').collect();
    let new: Vec<_> = after.unwrap_or("").split_inclusive('\n').collect();
    let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let removed = &old[prefix..old.len() - suffix];
    let added = &new[prefix..new.len() - suffix];
    let header = |label: Option<&str>, side: &str| match label {
        Some(_) => format!("{side}/{path}"),
        None => "/dev/null".into(),
    };
    let mut output = format!("--- {}\n+++ {}\n", header(before, "a"), header(after, "b"));
    if !removed.is_empty() || !added.is_empty() {
        let start = prefix.saturating_sub(CONTEXT);
        let before_change = &old[start..prefix];
        let after_change = &old[old.len() - suffix..(old.len() - suffix + CONTEXT).min(old.len())];
        let around = before_change.len() + after_change.len();
        let range = |lines: usize| (start + usize::from(lines > 0), lines);
        let (old_start, old_len) = range(removed.len() + around);
        let (new_start, new_len) = range(added.len() + around);
        output.push_str(&format!(
            "@@ -{old_start},{old_len} +{new_start},{new_len} @@\n"
        ));
        for (sign, lines) in [
            (' ', before_change),
            ('-', removed),
            ('+', added),
            (' ', after_change),
        ] {
            for line in lines {
                output.push(sign);
                output.push_str(line);
                if !line.ends_with('\n') {
                    output.push_str("\n\\ No newline at end of file\n");
                }
            }
        }
    }
    (output, added.len(), removed.len())
}

impl Change {
    pub fn prepare(
        root: &Root,
        path: String,
        action: Action,
        base: Option<&str>,
        edits: &[Edit],
        content: Option<String>,
    ) -> Result<Self> {
        let full = root.resolve(Some(&path), matches!(action, Action::Create))?;
        let before = if matches!(action, Action::Create) {
            if full.try_exists()? {
                return Err(stale());
            }
            None
        } else {
            let bytes = read_project_file(root, &path)?;
            if base != Some(sha256(&bytes).as_str()) {
                return Err(stale());
            }
            Some(bytes)
        };
        let old = before.as_deref().map(as_text).transpose()?;
        let after = match action {
            Action::Create => content.map(String::into_bytes),
            Action::Delete => None,
            Action::Edit => {
                let mut text = old.unwrap_or_default().to_owned();
                for edit in edits {
                    let old_text = edit.old_text.replace("\r\n", "\n");
                    if old_text.is_empty() {
                        return Err(Error::new("invalid_arguments", "old_text vazio"));
                    }
                    let normalized = text.replace("\r\n", "\n");
                    let start = normalized
                        .find(&old_text)
                        .ok_or_else(|| Error::new("no_match", "Trecho não encontrado"))?;
                    let next = start + old_text.chars().next().unwrap().len_utf8();
                    if normalized[next..].contains(&old_text) {
                        return Err(Error::new(
                            "ambiguous_match",
                            "Trecho ocorre mais de uma vez",
                        ));
                    }
                    let from = original_offset(&text, start);
                    let to = original_offset(&text, start + old_text.len());
                    let use_crlf = crlf(&text[from..to])
                        .or_else(|| crlf(&text[from..]))
                        .or_else(|| crlf(&text))
                        .unwrap_or(false);
                    let replacement = edit.new_text.replace("\r\n", "\n");
                    let replacement = if use_crlf {
                        replacement.replace('\n', "\r\n")
                    } else {
                        replacement
                    };
                    text.replace_range(from..to, &replacement);
                    if text.len() > MAX_BYTES {
                        return Err(Error::new("too_large", "Edição acima de 1 MiB"));
                    }
                }
                let mut bytes = Vec::new();
                if before
                    .as_deref()
                    .is_some_and(|bytes| bytes.starts_with(BOM))
                {
                    bytes.extend_from_slice(BOM);
                }
                bytes.extend(text.into_bytes());
                Some(bytes)
            }
        };
        if after.as_ref().is_some_and(|bytes| bytes.len() > MAX_BYTES) {
            return Err(Error::new("too_large", "Arquivo acima de 1 MiB"));
        }
        let new = after.as_deref().map(as_text).transpose()?;
        let (diff, added, removed) = diff(&path, old, new);
        Ok(Self {
            preview: Preview {
                path,
                action,
                diff,
                added,
                removed,
            },
            before,
            after,
        })
    }

    pub fn apply(&self, root: &Root) -> Result<()> {
        self.write(root, &self.before, &self.after)
    }
    pub fn revert(&self, root: &Root) -> Result<()> {
        self.write(root, &self.after, &self.before)
    }

    fn write(
        &self,
        root: &Root,
        expected: &Option<Vec<u8>>,
        replacement: &Option<Vec<u8>>,
    ) -> Result<()> {
        let path = root.resolve(Some(&self.preview.path), true)?;
        let parent = path
            .parent()
            .ok_or_else(|| Error::new("outside_root", "Arquivo sem pasta pai"))?;
        let _directory = root.hold_directory(parent)?;
        let path = root.resolve(Some(&self.preview.path), true)?;
        let lock = file_lock(&path)?;
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let staged = replacement
            .as_ref()
            .map(|bytes| -> Result<_> {
                let mut temp = tempfile::NamedTempFile::new_in(parent)?;
                temp.write_all(bytes)?;
                temp.as_file().sync_all()?;
                Ok(temp)
            })
            .transpose()?;
        let path = root.resolve(Some(&self.preview.path), true)?;
        let current = match open_read(&path) {
            Ok(file) => Some(file),
            Err(e) if e.code == "not_found" => None,
            Err(e) => return Err(e),
        };
        let current_bytes = current.as_ref().map(read).transpose().map_err(|e| {
            if e.code == "too_large" {
                stale()
            } else {
                e
            }
        })?;
        if &current_bytes != expected {
            return Err(stale());
        }
        match staged {
            Some(temp) if current.is_some() => {
                temp.as_file()
                    .set_permissions(current.as_ref().unwrap().metadata()?.permissions())?;
                // Windows refuses to replace a file while any handle to it is open.
                drop(current);
                temp.persist(&path).map_err(|e| e.error)?;
            }
            Some(temp) => {
                temp.persist_noclobber(&path).map_err(|e| {
                    if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                        stale()
                    } else {
                        e.error.into()
                    }
                })?;
            }
            None => {
                drop(current);
                fs::remove_file(&path)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread, time::Duration};

    #[test]
    fn concurrent_delete_and_edit_share_the_file_lock() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::open(dir.path()).unwrap();
        let path = root.path().join("sample.txt");
        fs::write(&path, "original").unwrap();
        let base = sha256(b"original");
        let delete = Change::prepare(
            &root,
            "sample.txt".into(),
            Action::Delete,
            Some(&base),
            &[],
            None,
        )
        .unwrap();
        let edit = Change::prepare(
            &root,
            "sample.txt".into(),
            Action::Edit,
            Some(&base),
            &[Edit {
                old_text: "original".into(),
                new_text: "editado".into(),
            }],
            None,
        )
        .unwrap();

        let lock = file_lock(&path).unwrap();
        let guard = lock.lock().unwrap();
        let (done, results) = mpsc::channel();
        let blocked = thread::scope(|scope| {
            for change in [&delete, &edit] {
                let done = done.clone();
                let root = &root;
                scope.spawn(move || done.send(change.apply(root)).unwrap());
            }
            let blocked = matches!(
                results.recv_timeout(Duration::from_millis(150)),
                Err(mpsc::RecvTimeoutError::Timeout)
            );
            drop(guard);
            blocked
        });
        assert!(blocked, "As alterações devem aguardar pelo mesmo arquivo");
        let outcomes: Vec<_> = results.try_iter().collect();
        assert_eq!(outcomes.iter().filter(|result| result.is_ok()).count(), 1);
        assert_eq!(
            outcomes
                .iter()
                .filter(|result| result
                    .as_ref()
                    .is_err_and(|error| error.code == "stale_file"))
                .count(),
            1
        );
    }
}

#[cfg(test)]
mod preview_tests {
    use super::*;

    #[test]
    fn project_preview_rejects_invalid_paths_and_enforces_its_read_limit() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("page.html"), b"html").unwrap();
        fs::write(dir.path().join(".env"), b"secret").unwrap();
        fs::create_dir(dir.path().join("folder.html")).unwrap();
        let root = Root::open(dir.path()).unwrap();
        assert_eq!(
            read_project_file_up_to(&root, "page.html", 4).unwrap(),
            b"html"
        );
        assert_eq!(
            read_project_file_up_to(&root, "page.html", 3)
                .unwrap_err()
                .code,
            "too_large"
        );
        assert_eq!(
            read_project_file_up_to(&root, ".env", 20).unwrap_err().code,
            "secret_blocked"
        );
        for path in [
            "../page.html",
            "C:/page.html",
            "page.html:secret",
            "folder.html",
        ] {
            assert!(read_project_file_up_to(&root, path, 20).is_err(), "{path}");
        }
    }
}
