use crate::{tools, Error, Result};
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
    fn complete<'a>(
        &'a self,
        model: &'a str,
        messages: &'a [Value],
    ) -> Pin<Box<dyn Future<Output = Result<Reply>> + Send + 'a>>;
}

/// A model and the reasoning levels it accepts, if any.
#[derive(Clone, Debug, Serialize)]
pub struct ModelInfo {
    pub id: String,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
}

pub struct HttpClient {
    client: reqwest::Client,
    endpoint: reqwest::Url,
    api_key: Option<String>,
    effort: Option<String>,
}

impl HttpClient {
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
        })
    }
}

fn completion_transport_error() -> Error {
    Error::new("io", "Falha na chamada ao modelo configurado")
}

impl HttpClient {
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

    async fn post_completion(
        &self,
        body: &Value,
        timeout: Option<std::time::Duration>,
    ) -> Result<reqwest::Response> {
        let mut request = self.client.post(self.endpoint.clone()).json(body);
        if let Some(key) = &self.api_key {
            request = request.bearer_auth(key);
        }
        if let Some(timeout) = timeout {
            request = request.timeout(timeout);
        }
        let response = request
            .send()
            .await
            .map_err(|_| completion_transport_error())?;
        if !response.status().is_success() {
            return Err(Error::new(
                "io",
                format!("Modelo retornou HTTP {}", response.status().as_u16()),
            ));
        }
        Ok(response)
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
        struct Item {
            id: String,
            #[serde(default)]
            reasoning: Option<Reasoning>,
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
                    id: item.id,
                    efforts: reasoning.supported_efforts,
                    default_effort: reasoning.default_effort,
                }
            })
            .collect())
    }
}

impl ModelClient for HttpClient {
    fn complete<'a>(
        &'a self,
        model: &'a str,
        messages: &'a [Value],
    ) -> Pin<Box<dyn Future<Output = Result<Reply>> + Send + 'a>> {
        Box::pin(async move {
            #[derive(Deserialize)]
            struct Choice {
                message: Reply,
                finish_reason: Option<String>,
            }
            #[derive(Deserialize)]
            struct Completion {
                choices: Vec<Choice>,
            }

            let mut body = json!({
                "model": model, "messages": messages, "tools": tools::schemas(),
            });
            if let Some(effort) = &self.effort {
                body["reasoning_effort"] = json!(effort);
            }
            let mut response = self.post_completion(&body, None).await?;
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
        })
    }
}
