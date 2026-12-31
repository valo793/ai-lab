//! Scripted model for `fixtures/projeto-demo`. Tools and files are always real.
use local_agent::{
    model::{Call, ModelClient, Reply},
    Error, Result,
};
use serde_json::{json, Value};
use std::{future::Future, pin::Pin};

pub struct Script;

fn step(text: &str, id: &str, tool: &str, arguments: Value) -> Reply {
    Reply {
        content: Some(text.into()),
        tool_calls: vec![Call::new(id, tool, arguments)],
    }
}

fn next(messages: &[Value]) -> Result<Reply> {
    let done = |text: &str| {
        Ok(Reply {
            content: Some(text.into()),
            tool_calls: vec![],
        })
    };
    let test = json!({"program": "node", "args": ["--test"]});
    let Some(last) = messages.last().filter(|message| message["role"] == "tool") else {
        return Ok(step(
            "Vou rodar os testes para ver a falha.",
            "antes",
            "run_command",
            test,
        ));
    };
    let result: Value = serde_json::from_str(last["content"].as_str().unwrap_or_default())
        .map_err(|_| Error::new("io", "Resultado de ferramenta incompatível"))?;
    if result["ok"] != true {
        return done("Parei: a ação foi recusada ou falhou.");
    }
    match last["tool_call_id"].as_str() {
        Some("antes") if result["exit_code"] == 0 => done("Os testes já passam."),
        Some("antes") => Ok(step(
            "Um teste falhou. Vou ler a regra do desconto.",
            "ler",
            "read_file",
            json!({"path": "src/desconto.js"}),
        )),
        Some("ler") => Ok(step(
            "A comparação exclui o próprio limite. Vou corrigir.",
            "editar",
            "edit_file",
            json!({
                "path": "src/desconto.js", "base_sha256": result["sha256"],
                "edits": [{"old_text": "subtotal > MINIMO", "new_text": "subtotal >= MINIMO"}]
            }),
        )),
        Some("editar") => Ok(step(
            "Agora confirmo com os testes.",
            "depois",
            "run_command",
            test,
        )),
        Some("depois") if result["exit_code"] == 0 => {
            done("Corrigido: o desconto agora vale a partir de R$ 100,00, e os testes passam.")
        }
        _ => done("Os testes continuam falhando."),
    }
}

impl ModelClient for Script {
    fn simulated(&self) -> bool {
        true
    }
    fn complete<'a>(
        &'a self,
        _: &'a str,
        messages: &'a [Value],
        tools: &'a [Value],
    ) -> Pin<Box<dyn Future<Output = Result<Reply>> + Send + 'a>> {
        Box::pin(async move {
            if tools
                .iter()
                .any(|tool| tool["function"]["name"] == "run_command")
            {
                next(messages)
            } else {
                Ok(Reply {
                    content: Some("Olá! Como posso ajudar?".into()),
                    tool_calls: vec![],
                })
            }
        })
    }
}
