//! Turns a question in Portuguese into one query or Python file, runs it and lets the model fix it once.
use crate::{
    data::{Data, Workspace},
    model::HttpClient,
    Error, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{future::Future, pin::Pin};

pub trait Lookup: Send + Sync {
    fn ask<'a>(
        &'a self,
        question: &'a str,
        python: bool,
    ) -> Pin<Box<dyn Future<Output = Result<Answer>> + Send + 'a>>;
}

const MAX_TOKENS: u32 = 6000;
const PREVIOUS: usize = 4;

const RULES: &str = "Você escreve uma consulta SQL do DuckDB para responder a pergunta da pessoa sobre os dados dela.
Use só as tabelas e colunas do catálogo, sempre com o nome completo que aparece nele. Um único SELECT.
Os itens marcados com (conceito) são definições prontas e conferidas pela pessoa: prefira-os quando bastarem.
Campo vazio é NULL: use IS NULL, nunca ''. Mês ou semestre sem ano quer dizer o deste ano.
Os dados podem ter lançamentos futuros. Se a pergunta não fala do futuro nem dá um período fechado, não passe de hoje.
Compare textos com o valor exato que aparece no catálogo ou em \"Valores achados\".
Valores em centavos devem sair em reais. Colunas em reais terminam em _reais.
Dê às colunas nomes curtos em português, sem acento. Mês sai como número de 1 a 12, na coluna mes. Traga só as colunas que a pergunta pede.
Quando houver tempo, ordene pelo tempo. Em comparações, ordene do maior para o menor.
Para comparar duas tabelas, some cada uma por mês antes do JOIN, senão as linhas se repetem e a soma infla. Categoria pode ter subcategorias. Para o maior ou o menor, e só nesse caso, traga apenas as linhas com esse valor, com os empates: QUALIFY rank() OVER (ORDER BY valor DESC) = 1.
Se o catálogo não tem o dado pedido, deixe sql vazio e explique em aviso em uma ou duas frases, sem citar catálogo nem tabelas. Se há consulta, aviso fica vazio. Nunca invente nem use um dado parecido no lugar.
Em leitura, diga em uma ou duas frases simples o que a consulta conta, com o período e os filtros, para quem não sabe SQL. Comece direto pelo que é somado, contado ou listado, sem dizer \"a consulta\". Não cite nomes de tabelas ou colunas nem afirme resultados, porque você ainda não os viu.
Em titulo, escreva a pergunta que a consulta responde, em até 80 letras.
Escreva sql com quebras de linha e recuo.";

const PYTHON_RULES: &str = "Você escreve um arquivo Python curto, com pandas, para responder o pedido da pessoa sobre os dados dela.
Comece com import ailab. ailab.tabela(\"nome completo\") devolve a tabela inteira num DataFrame. ailab.sql(\"SELECT …\") devolve o resultado de uma consulta do DuckDB num DataFrame.
Use só as tabelas e colunas do catálogo, sempre com o nome completo que aparece nele.
Os itens marcados com (conceito) são definições prontas e conferidas pela pessoa: prefira-os quando bastarem.
Use só pandas e a biblioteca padrão. Não há internet, arquivos nem gráficos: o aplicativo desenha o gráfico.
A última linha é a resposta, um DataFrame ou uma Series, sem print. Use print só para um número ou aviso que complete a resposta.
Campo vazio é None ou NaN. Colunas DATE e TIMESTAMP chegam como datetime. Para dar nome a um número, use map com um dicionário: df[\"dia\"].dt.dayofweek.map({0: \"segunda\", …}). Mês ou semestre sem ano quer dizer o deste ano.
Os dados podem ter lançamentos futuros. Se a pergunta não fala do futuro nem dá um período fechado, não passe de hoje.
Compare textos com o valor exato que aparece no catálogo ou em \"Valores achados\".
Valores em centavos devem sair em reais. Colunas em reais terminam em _reais. Dê às colunas novas nomes curtos em português, sem acento.
Quando houver tempo, ordene pelo tempo. Em comparações, ordene do maior para o menor.
Se o catálogo não tem o dado pedido, deixe codigo vazio e explique em aviso em uma ou duas frases, sem citar catálogo nem tabelas. Se há código, aviso fica vazio. Nunca invente nem use um dado parecido no lugar.
Em leitura, diga em uma ou duas frases simples o que o código conta, com o período e os filtros. Não cite nomes de tabelas ou colunas nem afirme resultados, porque você ainda não os viu.
Em titulo, escreva a pergunta que o código responde, em até 80 letras.
Comente só o que não for óbvio, e nunca repita a leitura nem o título dentro do código.";

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Language {
    #[default]
    Sql,
    Python,
}

impl Language {
    fn rules(self) -> &'static str {
        match self {
            Self::Sql => RULES,
            Self::Python => PYTHON_RULES,
        }
    }

    /// What the rules call the text the model writes.
    fn field(self) -> &'static str {
        match self {
            Self::Sql => "sql",
            Self::Python => "codigo",
        }
    }

    /// Python that fails still returns what it printed, so its error comes inside the result.
    async fn run(self, data: &Data, code: String) -> Result<Value> {
        match self {
            Self::Sql => data.workspace(Workspace::Query { sql: code }).await,
            Self::Python => {
                let result = data.workspace(Workspace::RunPython { code }).await?;
                match result["erro"].as_str() {
                    Some(error) => Err(Error::new("refused", error)),
                    None => Ok(result),
                }
            }
        }
    }
}

#[derive(Deserialize)]
pub struct Earlier {
    pub titulo: String,
    pub sql: String,
}

/// One exchange of the chat about a file.
#[derive(Deserialize)]
pub struct Said {
    pub pedido: String,
    pub resposta: String,
}

#[derive(Deserialize)]
pub struct Question {
    pub pergunta: String,
    /// The person's date, as `2026-12-30`.
    pub hoje: String,
    /// Queries already in the notebook, so that \"e só no cartão?\" makes sense.
    #[serde(default)]
    pub anteriores: Vec<Earlier>,
    #[serde(default)]
    pub linguagem: Language,
    /// The query or file to change instead of writing a new one.
    pub codigo: Option<String>,
    /// Why it did not run.
    pub erro: Option<String>,
    /// What was already said about this file, so that "explique melhor" makes sense.
    #[serde(default)]
    pub conversa: Vec<Said>,
}

#[derive(Default, Deserialize)]
struct Draft {
    #[serde(default)]
    titulo: String,
    #[serde(default)]
    leitura: String,
    #[serde(default, alias = "sql")]
    codigo: String,
    #[serde(default)]
    aviso: String,
}

#[derive(Debug, Serialize)]
pub struct Answer {
    pub titulo: String,
    pub leitura: String,
    /// Empty when the data asked for does not exist; `aviso` says so.
    pub codigo: String,
    pub aviso: String,
    pub resultado: Option<Value>,
    /// Why it still does not run after the model tried to fix it.
    pub erro: Option<String>,
}

fn opening(question: &Question, context: &Value) -> Vec<Value> {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    let mut request = String::new();
    let earlier = question
        .anteriores
        .iter()
        .skip(question.anteriores.len().saturating_sub(PREVIOUS));
    for Earlier { titulo, sql } in earlier {
        request += &format!("Consulta que já está no notebook, \"{titulo}\":\n{sql}\n\n");
    }
    let said = question
        .conversa
        .iter()
        .skip(question.conversa.len().saturating_sub(PREVIOUS));
    for Said { pedido, resposta } in said {
        request += &format!("Antes, a pessoa pediu: {pedido}\nVocê respondeu: {resposta}\n\n");
    }
    if let Some(code) = &question.codigo {
        let what = match question.linguagem {
            Language::Sql => "Mude esta consulta",
            Language::Python => "Mude este código",
        };
        request += &format!("{what}, mantendo o que não foi pedido para mudar:\n{code}\n\nSe o pedido for só uma pergunta sobre ele, sem nada para mudar, deixe {} vazio e responda em aviso, em português simples.\n\n", question.linguagem.field());
    }
    if let Some(error) = &question.erro {
        request += &format!("Não rodou. A resposta foi:\n{error}\n\n");
    }
    request += &format!("Pedido: {}", question.pergunta);
    let found: Vec<_> = context["achados"]
        .as_array()
        .into_iter()
        .flatten()
        .map(text)
        .collect();
    if !found.is_empty() {
        request += &format!("\n\nValores achados nos dados:\n{}", found.join("\n"));
    }
    vec![
        json!({"role": "system", "content": format!("{}\n\nHoje é {}.\n\nCatálogo:\n{}", question.linguagem.rules(), question.hoje, text(&context["catalogo"]))}),
        json!({"role": "user", "content": request}),
    ]
}

/// The model never receives rows: only the description of the data and, if it fails, the error.
pub async fn ask(
    data: &Data,
    client: &HttpClient,
    model: &str,
    question: &Question,
) -> Result<Answer> {
    let field = json!({"type": "string"});
    let code = question.linguagem.field();
    let schema = json!({
        "type": "object", "additionalProperties": false,
        "required": ["leitura", "titulo", code, "aviso"],
        "properties": {"leitura": field, "titulo": field, code: field, "aviso": field}
    });
    let context = data.context(&question.pergunta).await?;
    let mut messages = opening(question, &context);
    let mut fixed = false;
    loop {
        let reply = client
            .structured(model, &messages, &schema, MAX_TOKENS)
            .await?;
        let draft: Draft = serde_json::from_str(&reply)
            .map_err(|_| Error::new("io", "A IA respondeu fora do formato. Tente de novo."))?;
        let mut answer = Answer {
            titulo: draft.titulo.trim().chars().take(200).collect(),
            leitura: draft.leitura.trim().chars().take(1000).collect(),
            codigo: draft.codigo.trim().trim_end_matches(';').to_owned(),
            aviso: draft.aviso.trim().chars().take(1000).collect(),
            resultado: None,
            erro: None,
        };
        if answer.codigo.is_empty() {
            return Ok(answer);
        }
        // Models repeat the explanation here; a notice only matters when there is no query.
        answer.aviso.clear();
        match question.linguagem.run(data, answer.codigo.clone()).await {
            Ok(result) => {
                answer.resultado = Some(result);
                return Ok(answer);
            }
            Err(error) if error.code != "refused" => return Err(error),
            Err(error) if fixed => {
                answer.erro = Some(error.message);
                return Ok(answer);
            }
            Err(error) => {
                fixed = true;
                messages.push(json!({"role": "assistant", "content": reply}));
                messages.push(json!({"role": "user", "content": format!("Não rodou. A resposta foi: {}\nCorrija.", error.message)}));
            }
        }
    }
}
