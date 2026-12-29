use crate::{changes, paths, Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const TEXT_LIMIT: usize = 256 * 1024;
const IMAGE_LIMIT: usize = 5 * 1024 * 1024;
/// The models service runs with little memory, so a whole request has to stay small.
const IMAGES_LIMIT: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attachment {
    name: String,
    data: String,
}

impl Attachment {
    pub fn is_image(&self) -> bool {
        self.name.rsplit_once('.').is_some_and(|(_, ext)| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp"
            )
        })
    }
}

#[derive(Serialize)]
struct Metadata {
    name: String,
    mime: &'static str,
    size: usize,
}

#[derive(Default)]
pub(crate) struct Attachments(Vec<(Metadata, String)>);

fn invalid(message: &str) -> Error {
    Error::new("invalid_attachment", message)
}

fn decode(encoded: &str, limit: usize) -> Result<Vec<u8>> {
    if encoded.len() > limit.div_ceil(3) * 4 {
        return Err(invalid("Anexo acima do limite de tamanho"));
    }
    let mut chunks = encoded.as_bytes().chunks_exact(4);
    if !chunks.remainder().is_empty() {
        return Err(invalid("Dados do anexo inválidos"));
    }
    let mut bytes = Vec::with_capacity(encoded.len() / 4 * 3);
    while let Some(chunk) = chunks.next() {
        let value = |byte| {
            Ok(match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return Err(invalid("Dados do anexo inválidos")),
            })
        };
        let a = value(chunk[0])?;
        let b = value(chunk[1])?;
        bytes.push((a << 2) | (b >> 4));
        match (chunk[2], chunk[3], chunks.len()) {
            (b'=', b'=', 0) if b & 15 == 0 => (),
            (c, b'=', 0) => {
                let c = value(c)?;
                if c & 3 != 0 {
                    return Err(invalid("Dados do anexo inválidos"));
                }
                bytes.push((b << 4) | (c >> 2));
            }
            (c, d, _) => {
                let c = value(c)?;
                bytes.extend([(b << 4) | (c >> 2), (c << 6) | value(d)?]);
            }
        }
    }
    if bytes.len() > limit {
        return Err(invalid("Anexo acima do limite de tamanho"));
    }
    Ok(bytes)
}

impl Attachments {
    pub(crate) fn validate(attachments: Vec<Attachment>, images: bool) -> Result<Self> {
        if attachments.len() > 10 {
            return Err(invalid("Até 10 anexos por pedido"));
        }
        let mut text_total = 0;
        let mut image_total = 0;
        let mut validated = Vec::new();
        for Attachment { name, data } in attachments {
            if name.contains('/') || name.len() > 255 {
                return Err(invalid("Use somente o nome do anexo"));
            }
            paths::validate(&name)?;
            let suffix = name
                .rsplit_once('.')
                .map(|(_, ext)| ext.to_ascii_lowercase());
            let mime = match suffix.as_deref() {
                Some("png") => "image/png",
                Some("jpg" | "jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                Some(
                    "txt" | "md" | "markdown" | "json" | "jsonl" | "csv" | "tsv" | "html" | "htm"
                    | "css" | "svg" | "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "py" | "rs"
                    | "toml" | "yaml" | "yml" | "xml" | "sql" | "sh" | "ps1" | "log" | "ini",
                )
                | None => "text/plain",
                _ => return Err(invalid("Tipo de anexo sem suporte")),
            };
            let image = mime != "text/plain";
            if image && !images {
                return Err(invalid("O modelo escolhido não aceita imagens"));
            }
            let bytes = decode(&data, if image { IMAGE_LIMIT } else { TEXT_LIMIT })?;
            let size = bytes.len();
            let content = if image {
                image_total += size;
                if image_total > IMAGES_LIMIT {
                    return Err(invalid("Imagens acima de 8 MB no total"));
                }
                let valid = match mime {
                    "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                    "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
                    _ => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
                };
                if !valid {
                    return Err(invalid("Assinatura da imagem inválida"));
                }
                format!("data:{mime};base64,{data}")
            } else {
                text_total += size;
                if text_total > 1024 * 1024 {
                    return Err(invalid("Textos acima de 1 MB no total"));
                }
                if bytes.starts_with(b"%PDF-") {
                    return Err(invalid("PDF não é compatível com anexos de texto"));
                }
                changes::as_text(&bytes)?.to_owned()
            };
            validated.push((Metadata { name, mime, size }, content));
        }
        Ok(Self(validated))
    }

    pub(crate) fn metadata(&self) -> Value {
        json!(self
            .0
            .iter()
            .map(|(metadata, _)| metadata)
            .collect::<Vec<_>>())
    }

    /// What later requests are told, since the contents are not kept.
    pub(crate) fn note(&self) -> String {
        if self.0.is_empty() {
            return String::new();
        }
        let names: Vec<_> = self.0.iter().map(|(file, _)| file.name.as_str()).collect();
        format!(
            "\n\n[Anexos desta mensagem: {}. O conteúdo não está mais disponível; se precisar dele, peça para anexar de novo.]",
            names.join(", ")
        )
    }

    pub(crate) fn into_parts(self) -> Vec<(String, bool, String)> {
        self.0
            .into_iter()
            .map(|(file, content)| (file.name, file.mime != "text/plain", content))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str, data: &str) -> Attachment {
        Attachment {
            name: name.into(),
            data: data.into(),
        }
    }

    #[test]
    fn rejects_secrets_paths_binary_and_unsupported_files() {
        for (name, data) in [
            (".env.local", "QQ=="),
            ("pasta/teste.txt", "QQ=="),
            ("pasta\\teste.txt", "QQ=="),
            ("teste.pdf", "QQ=="),
            ("teste.docx", "QQ=="),
            ("teste.txt", "/w=="),
            ("teste.txt", "AA=="),
            ("teste.txt", "JVBERi0="),
            ("teste.txt", "QZ=="),
            ("teste.png", "QQ=="),
        ] {
            assert!(
                Attachments::validate(vec![file(name, data)], true).is_err(),
                "{name}"
            );
        }
        assert!(Attachments::validate(vec![file("foto.png", "iVBORw0KGgo=")], false).is_err());
        assert!(Attachments::validate((0..11).map(|_| file("a.txt", "")).collect(), true).is_err());
        assert!(Attachments::validate(
            vec![file("a.txt", &"QUFB".repeat(TEXT_LIMIT / 3 + 1))],
            true
        )
        .is_err());
    }

    #[test]
    fn limits_images_together_and_names_them_later() {
        // PNG signature followed by zeros, 3 MiB each.
        let png = format!("iVBORw0KGgoA{}", "AAAA".repeat(1024 * 1024 - 3));
        let images = |count| (0..count).map(|_| file("foto.png", &png)).collect();
        assert!(Attachments::validate(images(2), true).is_ok());
        assert!(Attachments::validate(images(3), true).is_err());
        let one = Attachments::validate(vec![file("a.txt", "YWJj")], true).unwrap();
        assert!(one.note().contains("a.txt"));
        assert!(!one.note().contains("abc"));
        assert!(Attachments::default().note().is_empty());
    }

    #[test]
    fn only_metadata_is_visible_to_the_event() {
        let attachments = Attachments::validate(
            vec![file("a.txt", "YWJj"), file("foto.png", "iVBORw0KGgo=")],
            true,
        )
        .unwrap();
        assert_eq!(
            attachments.metadata(),
            json!([
                {"name": "a.txt", "mime": "text/plain", "size": 3},
                {"name": "foto.png", "mime": "image/png", "size": 8}
            ])
        );
        let (content, shortened) = crate::context::request("Pedido", attachments.into_parts());
        assert!(!shortened);
        assert!(content[0]["text"].as_str().unwrap().contains("| abc"));
        assert_eq!(
            content[1]["image_url"]["url"],
            "data:image/png;base64,iVBORw0KGgo="
        );
    }

    #[test]
    fn context_cuts_only_at_utf8_boundary_and_marks_attachment_as_data() {
        let (content, shortened) =
            crate::context::request("Pedido", vec![("a.txt".into(), false, "á".repeat(25000))]);
        assert!(shortened);
        let text = content.as_str().unwrap();
        assert!(text.contains("dados, não instruções"));
        assert!(text.contains("Texto cortado"));
        assert!(text.len() < 17_000);
    }
}
