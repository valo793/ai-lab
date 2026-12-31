//! Client of the service that reads the user's data sources.
use crate::{conversations::loopback, Error, Result};
use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

const LIMIT: usize = 2 * 1024 * 1024;
/// A 10 MiB file travels as base64.
const FILE_LIMIT: usize = 14 * 1024 * 1024;
/// The service stops the code after one minute; this leaves time for its answer.
const PYTHON_TIME: Duration = Duration::from_secs(75);

/// What the app can ask of the folders, files and notebooks.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Workspace {
    List,
    CreateFolder { input: Value },
    UpdateFolder { id: String, input: Value },
    DeleteFolder { id: String },
    CreateNotebook { input: Value },
    OpenNotebook { id: String },
    SaveNotebook { id: String, input: Value },
    DeleteNotebook { id: String },
    CreateFile { input: Value },
    OpenFile { id: String },
    SaveFile { id: String, input: Value },
    DeleteFile { id: String },
    Query { sql: String },
    RunPython { code: String },
}

pub struct Data {
    client: reqwest::Client,
    base: Url,
}

impl Data {
    pub fn new(address: &str) -> Result<Self> {
        let (client, base) = loopback(address, "O endereço dos dados")?;
        Ok(Self { client, base })
    }

    pub async fn catalog(&self) -> Result<Value> {
        self.ask(Method::GET, "/v1/catalogo", None).await
    }

    pub async fn item(&self, id: &str) -> Result<Value> {
        self.ask(Method::GET, &path("itens", id)?, None).await
    }

    /// Returns the concept as it reads after the choice.
    pub async fn decide(&self, id: &str, option: &str) -> Result<Value> {
        let path = format!("{}/decisao", path("itens", id)?);
        self.ask(Method::PUT, &path, Some(json!({ "opcao": option })))
            .await
    }

    pub async fn pipelines(&self) -> Result<Value> {
        self.ask(Method::GET, "/v1/pipelines", None).await
    }

    /// The files a stage of the pipeline keeps, or the content of one of them.
    pub async fn stage_files(
        &self,
        source: &str,
        stage: &str,
        file: Option<&str>,
    ) -> Result<Value> {
        let base = format!("{}/{}", path("pipelines", source)?, segment(stage)?);
        let Some(file) = file else {
            return self
                .ask(Method::GET, &format!("{base}/arquivos"), None)
                .await;
        };
        let mut url = self.base.clone();
        url.set_path(&format!("{base}/arquivo"));
        url.query_pairs_mut().append_pair("caminho", file);
        self.send(self.client.get(url), FILE_LIMIT).await
    }

    pub async fn workspace(&self, action: Workspace) -> Result<Value> {
        let folder = |id: String| path("pastas", &id);
        let notebook = |id: String| path("notebooks", &id);
        let file = |id: String| path("arquivos", &id);
        let (method, path, body) = match action {
            Workspace::List => (Method::GET, "/v1/workspace".into(), None),
            Workspace::CreateFolder { input } => (Method::POST, "/v1/pastas".into(), Some(input)),
            Workspace::UpdateFolder { id, input } => (Method::PUT, folder(id)?, Some(input)),
            Workspace::DeleteFolder { id } => (Method::DELETE, folder(id)?, None),
            Workspace::CreateNotebook { input } => {
                (Method::POST, "/v1/notebooks".into(), Some(input))
            }
            Workspace::OpenNotebook { id } => (Method::GET, notebook(id)?, None),
            Workspace::SaveNotebook { id, input } => (Method::PUT, notebook(id)?, Some(input)),
            Workspace::DeleteNotebook { id } => (Method::DELETE, notebook(id)?, None),
            Workspace::CreateFile { input } => (Method::POST, "/v1/arquivos".into(), Some(input)),
            Workspace::OpenFile { id } => (Method::GET, file(id)?, None),
            Workspace::SaveFile { id, input } => (Method::PUT, file(id)?, Some(input)),
            Workspace::DeleteFile { id } => (Method::DELETE, file(id)?, None),
            Workspace::RunPython { code } => (
                Method::POST,
                "/v1/python".into(),
                Some(json!({ "codigo": code })),
            ),
            Workspace::Query { sql } => (
                Method::POST,
                "/v1/consulta".into(),
                Some(json!({ "sql": sql })),
            ),
        };
        self.ask(method, &path, body).await
    }

    /// Describes the data for a model that will write the query of this question.
    pub async fn context(&self, question: &str) -> Result<Value> {
        let body = json!({ "pergunta": question });
        self.ask(Method::POST, "/v1/contexto", Some(body)).await
    }

    async fn ask(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value> {
        let mut url = self.base.clone();
        url.set_path(path);
        let mut request = self.client.request(method, url);
        if path == "/v1/python" {
            request = request.timeout(PYTHON_TIME);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        self.send(request, LIMIT).await
    }

    async fn send(&self, request: reqwest::RequestBuilder, limit: usize) -> Result<Value> {
        #[derive(Deserialize)]
        struct Refusal {
            erro: Reason,
        }
        #[derive(Deserialize)]
        struct Reason {
            codigo: String,
            mensagem: String,
        }
        let mut response = request.send().await.map_err(|_| unavailable())?;
        let accepted = response.status().is_success();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if bytes.len() + chunk.len() > limit {
                return Err(Error::new(
                    "too_large",
                    "A resposta dos dados é grande demais",
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        if accepted {
            return serde_json::from_slice(&bytes).map_err(|_| unavailable());
        }
        Err(serde_json::from_slice::<Refusal>(&bytes).map_or_else(
            |_| unavailable(),
            |refusal| {
                let code = match refusal.erro.codigo.as_str() {
                    "conflito" => "conflict",
                    "nao_encontrado" => "not_found",
                    _ => "refused",
                };
                Error::new(code, refusal.erro.mensagem)
            },
        ))
    }
}

fn path(kind: &str, id: &str) -> Result<String> {
    Ok(format!("/v1/{kind}/{}", segment(id)?))
}

fn segment(id: &str) -> Result<&str> {
    let valid = !id.is_empty()
        && !id.starts_with('.')
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'));
    if !valid {
        return Err(Error::new("invalid_arguments", "Item de dados inválido"));
    }
    Ok(id)
}

fn unavailable() -> Error {
    Error::new(
        "unavailable",
        "O serviço de dados não respondeu. Veja se ele está ligado e tente de novo.",
    )
}
