use crate::{
    changes::{as_text, read_project_file, sha256, Edit},
    paths::Root,
    Error, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::VecDeque, fs};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct List {
    pub path: Option<String>,
    pub depth: Option<usize>,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchKind {
    Name,
    Content,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Search {
    pub query: String,
    pub kind: SearchKind,
    pub path: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Read {
    pub path: String,
    pub start_line: Option<usize>,
    pub end_line: Option<usize>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    pub path: String,
    pub content: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditFile {
    pub path: String,
    pub base_sha256: String,
    pub edits: Vec<Edit>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Delete {
    pub path: String,
    pub base_sha256: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Run {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub timeout_s: Option<u64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

pub enum Tool {
    List(List),
    Search(Search),
    Read(Read),
    Create(Create),
    Edit(EditFile),
    Delete(Delete),
    GitStatus,
    Run(Run),
}

const NAMES: &[&str] = &[
    "list_files",
    "search_files",
    "read_file",
    "create_file",
    "edit_file",
    "delete_file",
    "git_status",
    "run_command",
];

pub fn known_name(name: &str) -> &str {
    if NAMES.contains(&name) {
        name
    } else {
        "unknown"
    }
}

/// Models often write `./src/app.js`. `Root` still checks what is left.
fn relative(path: &mut String) {
    while let Some(rest) = path.strip_prefix("./") {
        *path = rest.to_owned();
    }
}

/// `.`, `./` and `/` are how models name the project folder, which is `None` here.
fn folder(path: &mut Option<String>) {
    if let Some(value) = path {
        relative(value);
        value.truncate(value.trim_end_matches('/').len());
        if matches!(value.as_str(), "" | ".") {
            *path = None;
        }
    }
}

impl Tool {
    pub fn parse(name: &str, arguments: &str) -> Result<Self> {
        fn decode<T: serde::de::DeserializeOwned>(input: &str) -> Result<T> {
            if input.len() > 2 * 1024 * 1024 || !input.trim_start().starts_with('{') {
                return Err(invalid("Esperado objeto JSON de argumentos"));
            }
            serde_json::from_str(input)
                .map_err(|error| invalid(&format!("Argumentos incompatíveis: {error}")))
        }
        fn hash(input: &str) -> Result<()> {
            if input.len() != 64 || !input.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(invalid("base_sha256 inválido"));
            }
            Ok(())
        }
        let mut tool = match name {
            "list_files" => {
                let args: List = decode(arguments)?;
                if args.depth.is_some_and(|depth| depth > 5) {
                    return Err(invalid("depth acima de 5"));
                }
                Self::List(args)
            }
            "search_files" => {
                let args: Search = decode(arguments)?;
                if args.query.is_empty() {
                    return Err(invalid("query vazia"));
                }
                Self::Search(args)
            }
            "read_file" => Self::Read(decode(arguments)?),
            "create_file" => Self::Create(decode(arguments)?),
            "edit_file" => {
                let mut args: EditFile = decode(arguments)?;
                hash(&args.base_sha256)?;
                args.base_sha256.make_ascii_lowercase();
                if args.edits.is_empty() {
                    return Err(invalid("edits vazio"));
                }
                Self::Edit(args)
            }
            "delete_file" => {
                let mut args: Delete = decode(arguments)?;
                hash(&args.base_sha256)?;
                args.base_sha256.make_ascii_lowercase();
                Self::Delete(args)
            }
            "git_status" => {
                let _: Empty = decode(arguments)?;
                Self::GitStatus
            }
            "run_command" => Self::Run(decode(arguments)?),
            _ => return Err(invalid("Ferramenta desconhecida")),
        };
        match &mut tool {
            Self::List(List { path, .. })
            | Self::Search(Search { path, .. })
            | Self::Run(Run { cwd: path, .. }) => folder(path),
            Self::Read(Read { path, .. })
            | Self::Create(Create { path, .. })
            | Self::Edit(EditFile { path, .. })
            | Self::Delete(Delete { path, .. }) => relative(path),
            Self::GitStatus => {}
        }
        Ok(tool)
    }

    pub fn path(&self) -> Option<&str> {
        match self {
            Self::List(a) => a.path.as_deref(),
            Self::Search(a) => a.path.as_deref(),
            Self::Read(a) => Some(&a.path),
            Self::Create(a) => Some(&a.path),
            Self::Edit(a) => Some(&a.path),
            Self::Delete(a) => Some(&a.path),
            Self::Run(a) => a.cwd.as_deref(),
            Self::GitStatus => None,
        }
    }
}

fn invalid(message: &str) -> Error {
    Error::new("invalid_arguments", message)
}

pub fn read(root: &Root, args: Read) -> Result<Value> {
    let start = args.start_line.unwrap_or(1);
    let end = args.end_line.unwrap_or(start.saturating_add(399));
    if start == 0 || end < start || end - start >= 400 {
        return Err(invalid("O intervalo deve conter de 1 a 400 linhas"));
    }
    let bytes = read_project_file(root, &args.path)?;
    let text = as_text(&bytes)?;
    let total_lines = text.lines().count();
    let content: String = text
        .split_inclusive('\n')
        .skip(start - 1)
        .take(end - start + 1)
        .collect();
    Ok(
        json!({"ok": true, "content": content, "sha256": sha256(&bytes), "start_line": start, "total_lines": total_lines}),
    )
}

const SCAN_LIMIT: usize = 4_000;
const MATCH_LIMIT: usize = 400;
const LINE_CHARS: usize = 300;

fn walk(
    root: &Root,
    path: Option<&str>,
    depth: usize,
    cancelled: impl Fn() -> bool,
    mut visit: impl FnMut(&str, bool) -> bool,
) -> Result<(usize, bool)> {
    let full = root.resolve(path, false)?;
    if full.is_file() {
        if let Some(path) = path {
            visit(path, false);
        }
        return Ok((0, false));
    }
    let mut queue = VecDeque::from([(path.unwrap_or("").to_owned(), depth)]);
    let mut omitted = 0;
    let mut scanned = 0;
    while let Some((relative, remaining)) = queue.pop_front() {
        if cancelled() {
            return Err(Error::new("cancelled", "Busca cancelada"));
        }
        if remaining == 0 {
            continue;
        }
        let dir = root.resolve((!relative.is_empty()).then_some(relative.as_str()), false)?;
        let _directory = root.hold_directory(&dir)?;
        for entry in fs::read_dir(dir)? {
            if cancelled() {
                return Err(Error::new("cancelled", "Busca cancelada"));
            }
            if scanned == SCAN_LIMIT {
                return Ok((omitted, true));
            }
            scanned += 1;
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                omitted += 1;
                continue;
            };
            let child = if relative.is_empty() {
                name
            } else {
                format!("{relative}/{name}")
            };
            let full = match root.resolve(Some(&child), false) {
                Ok(path) => path,
                Err(e) if matches!(e.code, "secret_blocked" | "outside_root" | "not_found") => {
                    omitted += 1;
                    continue;
                }
                Err(e) => return Err(e),
            };
            let is_dir = full.is_dir();
            if !visit(&child, is_dir) {
                return Ok((omitted, true));
            }
            if is_dir && remaining > 1 {
                queue.push_back((child, remaining - 1));
            }
        }
    }
    Ok((omitted, false))
}

pub fn list(root: &Root, args: List, cancelled: impl Fn() -> bool) -> Result<Value> {
    let mut entries = Vec::new();
    let (omitted, truncated) = walk(
        root,
        args.path.as_deref(),
        args.depth.unwrap_or(1),
        cancelled,
        |path, dir| {
            entries.push((path.to_owned(), dir));
            true
        },
    )?;
    entries.sort_unstable();
    let entries: Vec<_> = entries
        .into_iter()
        .map(|(path, dir)| json!({"path": path, "directory": dir}))
        .collect();
    Ok(json!({"ok": true, "entries": entries, "omitted": omitted, "truncated": truncated}))
}

pub fn search(root: &Root, args: Search, cancelled: impl Fn() -> bool) -> Result<Value> {
    let mut matches = Vec::new();
    let (omitted, truncated) = walk(
        root,
        args.path.as_deref(),
        usize::MAX,
        &cancelled,
        |path, dir| {
            match args.kind {
                SearchKind::Name => {
                    if path
                        .rsplit('/')
                        .next()
                        .unwrap_or_default()
                        .contains(&args.query)
                    {
                        matches.push(json!({"path": path}));
                    }
                }
                SearchKind::Content if !dir => {
                    let data = read_project_file(root, path);
                    if let Ok(bytes) = data {
                        if let Ok(text) = as_text(&bytes) {
                            for (index, line) in text.lines().enumerate() {
                                if cancelled() {
                                    return false;
                                }
                                if line.contains(&args.query) {
                                    matches.push(json!({"path": path, "line": index + 1, "text": line.trim().chars().take(LINE_CHARS).collect::<String>()}));
                                    if matches.len() == MATCH_LIMIT {
                                        return false;
                                    }
                                }
                            }
                        }
                    }
                }
                SearchKind::Content => (),
            }
            matches.len() < MATCH_LIMIT
        },
    )?;
    if cancelled() {
        return Err(Error::new("cancelled", "Busca cancelada"));
    }
    Ok(json!({"ok": true, "matches": matches, "omitted": omitted, "truncated": truncated}))
}

pub fn schemas() -> Vec<Value> {
    let string = || json!({"type":"string"});
    let integer = |min: usize, max: usize| json!({"type":"integer","minimum":min,"maximum":max});
    let hash = || json!({"type":"string","pattern":"^[a-fA-F0-9]{64}$"});
    let specs = [
        (
            NAMES[0],
            "Lista caminhos relativos",
            json!({"path":string(),"depth":integer(0,5)}),
            vec![],
        ),
        (
            NAMES[1],
            "Busca por nome ou conteúdo: texto exato, diferencia maiúsculas. Conteúdo devolve arquivo, linha e texto",
            json!({"path":string(),"query":string(),"kind":{"enum":["name","content"]}}),
            vec!["query", "kind"],
        ),
        (
            NAMES[2],
            "Lê até 400 linhas de um arquivo UTF-8. Se total_lines for maior, continue com start_line e end_line",
            json!({"path":string(),"start_line":integer(1,usize::MAX),"end_line":integer(1,usize::MAX)}),
            vec!["path"],
        ),
        (
            NAMES[3],
            "Propõe criar um arquivo",
            json!({"path":string(),"content":string()}),
            vec!["path", "content"],
        ),
        (
            NAMES[4],
            "Propõe editar trechos únicos",
            json!({"path":string(),"base_sha256":hash(),"edits":{"type":"array","minItems":1,"items":{"type":"object","properties":{"old_text":string(),"new_text":string()},"required":["old_text","new_text"],"additionalProperties":false}}}),
            vec!["path", "base_sha256", "edits"],
        ),
        (
            NAMES[5],
            "Propõe excluir um arquivo",
            json!({"path":string(),"base_sha256":hash()}),
            vec!["path", "base_sha256"],
        ),
        (NAMES[6], "Obtém o estado do Git", json!({}), vec![]),
        (
            NAMES[7],
            "Solicita execução sem isolamento",
            json!({"program":string(),"args":{"type":"array","items":string()},"cwd":string(),"timeout_s":integer(1,300)}),
            vec!["program", "args"],
        ),
    ];
    specs.into_iter().map(|(name, description, props, required)| {
        json!({"type":"function","function":{"name":name,"description":description,
            "parameters":{"type":"object","properties":props,"required":required,"additionalProperties":false}}})
    }).collect()
}
