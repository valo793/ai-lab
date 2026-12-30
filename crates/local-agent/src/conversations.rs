//! Client of the service that keeps conversations on the user's own server.
use crate::{Error, Result};
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

const LIMIT: usize = 8 * 1024 * 1024;

#[derive(Debug, Deserialize, Serialize)]
pub struct Summary {
    pub id: String,
    pub titulo: String,
    pub projeto: String,
    pub criada_em: String,
    pub atualizada_em: String,
    pub revisao: u64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Page {
    pub itens: Vec<Summary>,
    pub proximo: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Saved {
    #[serde(flatten)]
    pub summary: Summary,
    pub conteudo: Value,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Draft {
    pub titulo: String,
    pub projeto: String,
    pub revisao: u64,
    pub conteudo: Value,
}

/// Only loopback: the way to the server is an SSH tunnel.
pub(crate) fn loopback(address: &str, what: &str) -> Result<(reqwest::Client, Url)> {
    let invalid = || {
        Error::new(
            "invalid_arguments",
            format!("{what} deve ser http://127.0.0.1:porta"),
        )
    };
    let base = Url::parse(address).map_err(|_| invalid())?;
    let plain = format!(
        "http://127.0.0.1:{}/",
        base.port_or_known_default().unwrap_or_default()
    );
    if base.as_str().trim_end_matches('/') != plain.trim_end_matches('/') {
        return Err(invalid());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| Error::new("io", "Não foi possível iniciar o cliente HTTP"))?;
    Ok((client, base))
}

pub struct Conversations {
    client: reqwest::Client,
    base: Url,
}

impl Conversations {
    pub fn new(address: &str) -> Result<Self> {
        let (client, base) = loopback(address, "O endereço das conversas")?;
        Ok(Self { client, base })
    }

    pub async fn list(&self, before: Option<&str>) -> Result<Page> {
        let mut url = self.url(None)?;
        if let Some(cursor) = before {
            url.query_pairs_mut().append_pair("antes", cursor);
        }
        self.read(Method::GET, url, None).await
    }

    pub async fn load(&self, id: &str) -> Result<Saved> {
        self.read(Method::GET, self.url(Some(id))?, None).await
    }

    /// Returns the new revision.
    pub async fn save(&self, id: &str, draft: &Draft) -> Result<u64> {
        #[derive(Deserialize)]
        struct Receipt {
            revisao: u64,
        }
        let receipt: Receipt = self
            .read(Method::PUT, self.url(Some(id))?, Some(json!(draft)))
            .await?;
        Ok(receipt.revisao)
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.send(Method::DELETE, self.url(Some(id))?, None).await?;
        Ok(())
    }

    fn url(&self, id: Option<&str>) -> Result<Url> {
        let mut path = "/v1/conversas".to_owned();
        if let Some(id) = id {
            let uuid = id.len() == 36
                && id.bytes().enumerate().all(|(at, byte)| {
                    if [8, 13, 18, 23].contains(&at) {
                        byte == b'-'
                    } else {
                        matches!(byte, b'0'..=b'9' | b'a'..=b'f')
                    }
                });
            if !uuid {
                return Err(Error::new("invalid_arguments", "Conversa inválida"));
            }
            path = format!("{path}/{id}");
        }
        let mut url = self.base.clone();
        url.set_path(&path);
        Ok(url)
    }

    async fn send(
        &self,
        method: Method,
        url: Url,
        body: Option<Value>,
    ) -> Result<reqwest::Response> {
        let mut request = self.client.request(method, url).header("X-AI-Lab", "1");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|_| unavailable())?;
        match response.status() {
            status if status.is_success() => Ok(response),
            StatusCode::NOT_FOUND => Err(Error::new("not_found", "Conversa não encontrada")),
            StatusCode::CONFLICT => Err(Error::new(
                "conflict",
                "A conversa mudou em outro lugar. Abra de novo para continuar",
            )),
            StatusCode::PAYLOAD_TOO_LARGE => Err(Error::new(
                "too_large",
                "Conversa grande demais para guardar",
            )),
            _ => Err(unavailable()),
        }
    }

    async fn read<T: serde::de::DeserializeOwned>(
        &self,
        method: Method,
        url: Url,
        body: Option<Value>,
    ) -> Result<T> {
        let mut response = self.send(method, url, body).await?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if bytes.len() + chunk.len() > LIMIT + 64 * 1024 {
                return Err(Error::new("too_large", "Conversa grande demais"));
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| unavailable())
    }
}

fn unavailable() -> Error {
    Error::new("unavailable", "Servidor de conversas indisponível")
}
