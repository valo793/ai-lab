//! Turns a question in Portuguese into one query, runs it and lets the model fix it once.
use crate::{
    data::{Data, Workspace},
    model::HttpClient,
    Error, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const MAX_TOKENS: u32 = 6000;
const PREVIOUS: usize = 4;

const RULES: &str = "Você escreve uma consulta SQL do DuckDB para responder a pergunta da pessoa sobre os dados dela.
Use só as tabelas e colunas do catálogo, sempre com o nome completo (esquema.tabela). Um único SELECT.
Os conceitos meu.* são definições prontas e conferidas pela pessoa: prefira-os quando bastarem.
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

#[derive(Deserialize)]
pub struct Earlier {
    pub titulo: String,
    pub sql: String,
}

#[derive(Deserialize)]
pub struct Question {
    pub pergunta: String,
    /// The person's date, as `2026-12-30`.
    pub hoje: String,
    /// Queries already in the notebook, so that \"e só no cartão?\" makes sense.
    #[serde(default)]
    pub anteriores: Vec<Earlier>,
    /// The query to change instead of writing a new one.
    pub sql: Option<String>,
    /// Why that query did not run.
    pub erro: Option<String>,
}

#[derive(Default, Deserialize)]
struct Draft {
    #[serde(default)]
    titulo: String,
    #[serde(default)]
    leitura: String,
    #[serde(default)]
    sql: String,
    #[serde(default)]
    aviso: String,
}

#[derive(Debug, Serialize)]
pub struct Answer {
    pub titulo: String,
    pub leitura: String,
    /// Empty when the data asked for does not exist; `aviso` says so.
    pub sql: String,
    pub aviso: String,
    pub resultado: Option<Value>,
    /// Why the query still does not run after the model tried to fix it.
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
    if let Some(sql) = &question.sql {
        request +=
            &format!("Mude esta consulta, mantendo o que não foi pedido para mudar:\n{sql}\n\n");
    }
    if let Some(error) = &question.erro {
        request += &format!("Ela não rodou. O banco respondeu:\n{error}\n\n");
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
        json!({"role": "system", "content": format!("{RULES}\n\nHoje é {}.\n\nCatálogo:\n{}", question.hoje, text(&context["catalogo"]))}),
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
    let schema = json!({
        "type": "object", "additionalProperties": false,
        "required": ["leitura", "titulo", "sql", "aviso"],
        "properties": {"leitura": field, "titulo": field, "sql": field, "aviso": field}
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
            sql: draft.sql.trim().trim_end_matches(';').to_owned(),
            aviso: draft.aviso.trim().chars().take(1000).collect(),
            resultado: None,
            erro: None,
        };
        if answer.sql.is_empty() {
            return Ok(answer);
        }
        // Models repeat the explanation here; a notice only matters when there is no query.
        answer.aviso.clear();
        let query = Workspace::Query {
            sql: answer.sql.clone(),
        };
        match data.workspace(query).await {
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
                messages.push(json!({"role": "user", "content": format!("O banco recusou: {}\nCorrija a consulta.", error.message)}));
            }
        }
    }
}
