//! Keeps the conversation within what a local model can hold (about 32K tokens, its reply included).
use serde::Deserialize;
use serde_json::{json, Value};

/// Longest text a single tool result sends to the model, in bytes.
const RESULT_BYTES: usize = 16_000;
/// Above `FULL_BYTES`, old tool results are dropped until `TARGET_BYTES`.
const FULL_BYTES: usize = 48_000;
const TARGET_BYTES: usize = 28_000;
/// The latest results are what the model is working with, so they stay.
const KEEP_LAST: usize = 2;
/// What the model is told about earlier requests of the same conversation, in bytes.
const HISTORY_BYTES: usize = 12_000;
const TURN_BYTES: usize = 3_000;
const OMITTED: &str = "Resultado antigo retirado para liberar espaço. Peça de novo se precisar.";

fn size(message: &Value) -> usize {
    message["content"].as_str().map_or(0, str::len)
        + message
            .get("tool_calls")
            .map_or(0, |calls| calls.to_string().len())
}

/// Shortens a result, saying so: the start of a file, the end of a command's output.
pub fn shorten(mut result: Value) -> Value {
    let Some(fields) = result.as_object_mut() else {
        return result;
    };
    let mut shortened = false;
    for (name, value) in fields.iter_mut() {
        match value {
            Value::String(text) if text.len() > RESULT_BYTES => {
                shortened = true;
                *text = if matches!(name.as_str(), "stdout" | "stderr") {
                    let start = text.ceil_char_boundary(text.len() - RESULT_BYTES);
                    text[start..].to_owned()
                } else {
                    text[..text.floor_char_boundary(RESULT_BYTES)].to_owned()
                };
            }
            Value::Array(items) => {
                let mut total = 0;
                let fits = items
                    .iter()
                    .take_while(|item| {
                        total += item.to_string().len();
                        total <= RESULT_BYTES
                    })
                    .count();
                shortened |= fits < items.len();
                items.truncate(fits);
            }
            _ => {}
        }
    }
    if shortened {
        fields.insert(
            "shortened".into(),
            json!("Resultado grande demais, veio só uma parte. Use start_line e end_line ou uma busca mais específica."),
        );
    }
    result
}

/// Drops the oldest tool results once the conversation gets too long.
pub fn trim(messages: &mut [Value]) {
    let mut total: usize = messages.iter().map(size).sum();
    if total <= FULL_BYTES {
        return;
    }
    let results = messages.iter().filter(|m| m["role"] == "tool").count();
    for message in messages
        .iter_mut()
        .filter(|m| m["role"] == "tool")
        .take(results.saturating_sub(KEEP_LAST))
    {
        if total <= TARGET_BYTES {
            break;
        }
        let before = size(message);
        let short = json!({"omitted": OMITTED}).to_string();
        if before > short.len() {
            total -= before - short.len();
            message["content"] = json!(short);
        }
    }
}

/// An earlier request and how it ended.
#[derive(Clone, Debug, Deserialize)]
pub struct Turn {
    pub prompt: String,
    pub reply: String,
}

fn cut(text: &str) -> String {
    if text.len() <= TURN_BYTES {
        return text.to_owned();
    }
    format!("{} [...]", &text[..text.floor_char_boundary(TURN_BYTES)])
}

/// The most recent turns that fit, oldest first.
pub fn recall(turns: &[Turn]) -> Vec<Value> {
    let mut total = 0;
    let mut recent: Vec<_> = turns
        .iter()
        .rev()
        .map(|turn| (cut(&turn.prompt), cut(&turn.reply)))
        .take_while(|(prompt, reply)| {
            total += prompt.len() + reply.len();
            total <= HISTORY_BYTES
        })
        .collect();
    recent.reverse();
    recent
        .into_iter()
        .flat_map(|(prompt, reply)| {
            [
                json!({"role": "user", "content": prompt}),
                json!({"role": "assistant", "content": reply}),
            ]
        })
        .collect()
}
