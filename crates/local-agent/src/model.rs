use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{future::Future, pin::Pin};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Call {
    pub id: String,
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(default)]
    pub function: Function,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Function {
    #[serde(default)]
    pub name: String,
    #[serde(default, deserialize_with = "arguments")]
    pub arguments: String,
}

fn arguments<'de, D: serde::Deserializer<'de>>(
    decoder: D,
) -> std::result::Result<String, D::Error> {
    Ok(Value::deserialize(decoder)?
        .as_str()
        .unwrap_or_default()
        .to_owned())
}

impl Call {
    pub fn new(id: &str, name: &str, arguments: Value) -> Self {
        Self {
            id: id.into(),
            kind: "function".into(),
            function: Function {
                name: name.into(),
                arguments: arguments.to_string(),
            },
        }
    }
}

#[derive(Default, Deserialize)]
pub struct Reply {
    pub content: Option<String>,
    #[serde(default, deserialize_with = "calls")]
    pub tool_calls: Vec<Call>,
}

fn calls<'de, D: serde::Deserializer<'de>>(decoder: D) -> std::result::Result<Vec<Call>, D::Error> {
    Ok(Option::<Vec<Call>>::deserialize(decoder)?.unwrap_or_default())
}

pub trait ModelClient: Send + Sync {
    fn simulated(&self) -> bool {
        false
    }
    /// True when what the model receives goes to someone outside the user's network.
    fn leaves_network(&self) -> bool {
        false
    }
    fn complete<'a>(
        &'a self,
        model: &'a str,
        messages: &'a [Value],
        tools: &'a [Value],
    ) -> Pin<Box<dyn Future<Output = Result<Reply>> + Send + 'a>>;
}

/// What happens to the data sent to a model that runs outside the user's network.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DataPolicy {
    pub provider: String,
    pub trains_on_data: bool,
    pub notice: String,
}

impl DataPolicy {
    /// Assumes the worst about a service that says nothing.
    pub fn unknown() -> Self {
        Self {
            provider: "Serviço externo".into(),
            trains_on_data: true,
            notice: "Os dados saem da sua rede e podem ser guardados e usados para treinar modelos. Não envie senhas, dados pessoais nem código confidencial.".into(),
        }
    }
}

/// A model and the reasoning levels it accepts, if any.
#[derive(Clone, Debug, Serialize)]
pub struct ModelInfo {
    pub images: bool,
    pub name: Option<String>,
    pub custom: bool,
    pub policy: Option<String>,
    pub id: String,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    pub data_policy: Option<DataPolicy>,
}

pub struct HttpClient {
    client: reqwest::Client,
    endpoint: reqwest::Url,
    api_key: Option<String>,
    effort: Option<String>,
    exposure_accepted: bool,
    external: bool,
}

/// What to do in the list of outside models.
pub enum CustomModels<'a> {
    Keys,
    Discover(Value),
    Add(Value),
    Edit(&'a str, Value),
    Remove(&'a str),
    Restore,
}

impl HttpClient {
    /// Tells the server that the person accepted that the data leaves the network. Servers of such models refuse without it.
    pub fn with_exposure_accepted(mut self, accepted: bool) -> Self {
        self.exposure_accepted = accepted;
        self
    }

    /// Sets `reasoning_effort`; without it the server uses the model's default.
    pub fn with_effort(mut self, effort: Option<String>) -> Self {
        self.effort = effort;
        self
    }

    pub fn new(base_url: &str, api_key: Option<String>) -> Result<Self> {
        let invalid = || {
            Error::new(
                "invalid_arguments",
                "base_url deve usar HTTPS ou http://127.0.0.1",
            )
        };
        let mut url = reqwest::Url::parse(base_url).map_err(|_| invalid())?;
        let local_http = base_url
            .strip_prefix("http://")
            .and_then(|address| address.split(['/', ':']).next())
            == Some("127.0.0.1")
            && url.host_str() == Some("127.0.0.1");
        if !(url.scheme() == "https" || (url.scheme() == "http" && local_http))
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(invalid());
        }
        let base = url.path().trim_end_matches('/');
        let endpoint = if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };
        url.set_path(&endpoint);
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .map_err(|_| Error::new("io", "Não foi possível iniciar o cliente HTTP"))?;
        Ok(Self {
            client,
            endpoint: url,
            api_key,
            effort: None,
            exposure_accepted: false,
            external: false,
        })
    }
}

fn completion_transport_error() -> Error {
    Error::new("io", "Falha na chamada ao modelo configurado")
}

/// Only the service of outside models explains its errors in words meant for the user.
async fn refusal(mut response: reqwest::Response) -> Error {
    let status = response.status().as_u16();
    let explains = response.headers().contains_key("x-data-policy");
    let mut body = Vec::new();
    if explains || status == 503 {
        while let Ok(Some(chunk)) = response.chunk().await {
            body.extend_from_slice(&chunk);
            if body.len() > 16 * 1024 {
                break;
            }
        }
    }
    let error = serde_json::from_slice::<Value>(&body).unwrap_or_default()["error"].take();
    let code = if error["code"] == "data_exposure_not_accepted" {
        "data_exposure_not_accepted"
    } else {
        "io"
    };
    if error["code"] == "insufficient_memory" {
        return Error::new(
            "io",
            "Faltou memória no servidor do modelo para este pedido. Se você anexou uma imagem, tire-a ou escolha outro modelo.",
        );
    }
    match error["message"].as_str().filter(|_| explains) {
        Some(message) => Error::new(code, message.chars().take(1000).collect::<String>()),
        None => Error::new(code, format!("Modelo retornou HTTP {status}")),
    }
}

/// Reads the first choice of a completion, refusing cut and empty answers.
async fn reply(mut response: reqwest::Response) -> Result<Reply> {
    #[derive(Deserialize)]
    struct Choice {
        message: Reply,
        finish_reason: Option<String>,
    }
    #[derive(Deserialize)]
    struct Completion {
        choices: Vec<Choice>,
    }

    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| completion_transport_error())?
    {
        if body.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err(Error::new("too_large", "Resposta do modelo acima de 4 MiB"));
        }
        body.extend_from_slice(&chunk);
    }
    let completion: Completion = serde_json::from_slice(&body)
        .map_err(|_| Error::new("io", "Resposta incompatível com chat/completions"))?;
    let choice = completion
        .choices
        .into_iter()
        .next()
        .ok_or_else(|| Error::new("io", "Modelo não retornou escolhas"))?;
    if choice.message.tool_calls.is_empty() {
        if choice.finish_reason.as_deref() == Some("length") {
            return Err(Error::new(
                "reply_cut",
                "Resposta do modelo cortada pelo limite de tamanho",
            ));
        }
        if choice
            .message
            .content
            .as_deref()
            .unwrap_or("")
            .trim()
            .is_empty()
        {
            return Err(Error::new("io", "Modelo encerrou sem resposta"));
        }
    }
    Ok(choice.message)
}

impl HttpClient {
    /// Plain HTTP is only accepted on this computer, so everything else is somewhere outside.
    pub fn remote(&self) -> bool {
        self.endpoint.host_str() != Some("127.0.0.1")
    }

    pub async fn prepare(&self, model: &str) -> Result<()> {
        let body = json!({
            "model": model,
            "max_tokens": 16,
            "messages": [{"role": "user", "content": "Oi"}],
        });
        self.post_completion(&body, Some(std::time::Duration::from_secs(300)))
            .await?;
        Ok(())
    }

    /// Asks for a JSON answer in the given schema. The first request may wait for the model to load.
    pub async fn structured(
        &self,
        model: &str,
        messages: &[Value],
        schema: &Value,
        max_tokens: u32,
    ) -> Result<String> {
        let mut body = json!({
            "model": model, "messages": messages, "max_tokens": max_tokens, "temperature": 0,
            "response_format": {"type": "json_schema", "json_schema": {"name": "resposta", "strict": true, "schema": schema}},
        });
        if let Some(effort) = &self.effort {
            body["reasoning_effort"] = json!(effort);
        }
        let limit = std::time::Duration::from_secs(300);
        let reply = reply(self.post_completion(&body, Some(limit)).await?).await?;
        reply
            .content
            .ok_or_else(|| Error::new("io", "Modelo encerrou sem resposta"))
    }

    async fn post_completion(
        &self,
        body: &Value,
        timeout: Option<std::time::Duration>,
    ) -> Result<reqwest::Response> {
        if self.remote() && !self.exposure_accepted {
            return Err(Error::new(
                "data_exposure_not_accepted",
                format!("{} Confirme antes de enviar.", DataPolicy::unknown().notice),
            ));
        }
        let mut request = self.client.post(self.endpoint.clone()).json(body);
        if let Some(key) = &self.api_key {
            request = request.bearer_auth(key);
        }
        if self.exposure_accepted {
            request = request.header("X-Data-Exposure", "accepted");
        }
        if let Some(timeout) = timeout {
            request = request.timeout(timeout);
        }
        let response = request
            .send()
            .await
            .map_err(|_| completion_transport_error())?;
        if !response.status().is_success() {
            return Err(refusal(response).await);
        }
        Ok(response)
    }

    pub fn local_external(base_url: &str) -> Result<Self> {
        let mut client = Self::new(base_url, None)?;
        if client.endpoint.host_str() != Some("127.0.0.1") {
            return Err(Error::new(
                "invalid_arguments",
                "Use 127.0.0.1 para o serviço de modelos externos",
            ));
        }
        client.external = true;
        Ok(client)
    }

    pub async fn custom_models(&self, action: CustomModels<'_>) -> Result<Value> {
        let transport = || Error::new("io", "Serviço de modelos externos indisponível");
        if self.endpoint.host_str() != Some("127.0.0.1") {
            return Err(transport());
        }
        let mut url = self.endpoint.clone();
        let path = url.path().trim_end_matches("chat/completions").to_owned();
        url.set_path(&(path + "custom-models"));
        let segment = match &action {
            CustomModels::Keys => Some("keys"),
            CustomModels::Discover(_) => Some("discover"),
            CustomModels::Restore => Some("restore"),
            CustomModels::Add(_) => None,
            CustomModels::Edit(id, _) | CustomModels::Remove(id) => Some(*id),
        };
        if let Some(segment) = segment {
            // `push` escapes the slashes in a model id, but skips empty and dot segments.
            if matches!(segment, "" | "." | "..") {
                return Err(Error::new("invalid_arguments", "Modelo inválido"));
            }
            url.path_segments_mut()
                .map_err(|()| transport())?
                .push(segment);
        }
        let keys = matches!(action, CustomModels::Keys);
        let request = match action {
            CustomModels::Keys => self.client.get(url),
            CustomModels::Discover(body) | CustomModels::Add(body) => {
                self.client.post(url).json(&body)
            }
            CustomModels::Restore => self.client.post(url),
            CustomModels::Edit(_, body) => self.client.patch(url).json(&body),
            CustomModels::Remove(_) => self.client.delete(url),
        };
        let response = request
            .timeout(std::time::Duration::from_secs(30))
            .send()
            .await
            .map_err(|_| transport())?;
        match response.status().as_u16() {
            200 | 201 => response.json().await.map_err(|_| transport()),
            204 => Ok(Value::Null),
            400 => {
                let detail = response.json::<Value>().await.unwrap_or(Value::Null);
                let code = match detail["error"]["code"].as_str() {
                    Some("discovery_expired") => "discovery_expired",
                    Some("invalid_key_source") => "invalid_key_source",
                    _ => "invalid_arguments",
                };
                Err(Error::new(
                    code,
                    "Confira o provedor, o endereço HTTPS, a chave e o modelo",
                ))
            }
            404 if keys => Ok(serde_json::json!({ "keys": [] })),
            404 => Err(Error::new("not_found", "Modelo não encontrado")),
            409 => Err(Error::new(
                "conflict",
                "A lista de modelos mudou. Tente de novo",
            )),
            413 => Err(Error::new("vault_full", "O cofre de modelos está cheio")),
            401 => Err(Error::new("invalid_key", "O provedor recusou a chave")),
            502 => Err(Error::new(
                "upstream",
                "Não foi possível buscar modelos. Digite o nome do modelo",
            )),
            503 => Err(Error::new(
                "vault_unavailable",
                "O cofre de modelos está indisponível",
            )),
            _ => Err(transport()),
        }
    }

    /// Models the configured server reports as available.
    pub async fn models(&self) -> Result<Vec<ModelInfo>> {
        #[derive(Default, Deserialize)]
        struct Reasoning {
            #[serde(default)]
            supported_efforts: Vec<String>,
            default_effort: Option<String>,
        }
        #[derive(Deserialize)]
        struct Architecture {
            input_modalities: Option<Vec<String>>,
        }
        #[derive(Deserialize)]
        struct Item {
            #[serde(default)]
            images: bool,
            input_modalities: Option<Vec<String>>,
            architecture: Option<Architecture>,
            name: Option<String>,
            #[serde(default)]
            custom: bool,
            policy: Option<String>,
            id: String,
            #[serde(default)]
            reasoning: Option<Reasoning>,
            #[serde(default)]
            data_policy: Option<DataPolicy>,
        }
        #[derive(Deserialize)]
        struct List {
            data: Vec<Item>,
        }
        let transport = || Error::new("io", "Servidor do modelo indisponível");
        let mut url = self.endpoint.clone();
        let path = url.path().trim_end_matches("chat/completions").to_owned() + "models";
        url.set_path(&path);
        let mut request = self
            .client
            .get(url)
            .timeout(std::time::Duration::from_secs(5));
        if let Some(key) = &self.api_key {
            request = request.bearer_auth(key);
        }
        let response = request.send().await.map_err(|_| transport())?;
        if !response.status().is_success() {
            return Err(transport());
        }
        let list: List = response.json().await.map_err(|_| transport())?;
        Ok(list
            .data
            .into_iter()
            .map(|item| {
                let reasoning = item.reasoning.unwrap_or_default();
                ModelInfo {
                    images: item.images
                        || item
                            .input_modalities
                            .into_iter()
                            .chain(
                                item.architecture
                                    .and_then(|architecture| architecture.input_modalities),
                            )
                            .flatten()
                            .any(|modality| modality == "image"),
                    name: item.name,
                    custom: item.custom,
                    policy: item.policy,
                    id: item.id,
                    efforts: reasoning.supported_efforts,
                    default_effort: reasoning.default_effort,
                    data_policy: item
                        .data_policy
                        .or_else(|| self.remote().then(DataPolicy::unknown)),
                }
            })
            .collect())
    }
}

impl ModelClient for HttpClient {
    fn leaves_network(&self) -> bool {
        self.external || self.remote() || self.exposure_accepted
    }

    fn complete<'a>(
        &'a self,
        model: &'a str,
        messages: &'a [Value],
        tools: &'a [Value],
    ) -> Pin<Box<dyn Future<Output = Result<Reply>> + Send + 'a>> {
        Box::pin(async move {
            let mut body = json!({
                "model": model, "messages": messages,
            });
            if !tools.is_empty() {
                body["tools"] = json!(tools);
            }
            if let Some(effort) = &self.effort {
                body["reasoning_effort"] = json!(effort);
            }
            reply(self.post_completion(&body, None).await?).await
        })
    }
}
