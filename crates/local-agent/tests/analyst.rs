use local_agent::{
    analyst::{ask, Question},
    data::Data,
    model::HttpClient,
};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
};

/// Answers the requests in order and returns the path and body of each one.
fn serve(replies: Vec<(u16, Value)>) -> (String, thread::JoinHandle<Vec<(String, Value)>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let mut received = vec![];
        for (status, reply) in replies {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = vec![];
            let mut buffer = [0; 4096];
            let (path, body) = loop {
                let size = stream.read(&mut buffer).unwrap();
                request.extend_from_slice(&buffer[..size]);
                let text = String::from_utf8_lossy(&request);
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    if let Ok(body) = serde_json::from_str(body) {
                        break (head.split(' ').nth(1).unwrap().to_owned(), body);
                    }
                }
            };
            received.push((path, body));
            let reply = reply.to_string();
            write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
        }
        received
    });
    (address, server)
}

fn written(sql: &str, notice: &str) -> (u16, Value) {
    let content = json!({"leitura": "Soma os gastos.", "titulo": "Quanto gastei?", "sql": sql, "aviso": notice});
    (
        200,
        json!({"choices": [{"message": {"content": content.to_string()}, "finish_reason": "stop"}]}),
    )
}
fn context() -> (u16, Value) {
    (
        200,
        json!({"catalogo": "meu.gastos (conceito): Gastos.", "achados": ["meu.gastos.conta = 'Cartão'"]}),
    )
}
fn refused() -> (u16, Value) {
    (
        400,
        json!({"erro": {"codigo": "sql_invalido", "mensagem": "Coluna valo não existe"}}),
    )
}
fn question(extra: Value) -> Question {
    let mut body = json!({"pergunta": "e só no cartão?", "hoje": "2026-12-30", "anteriores": [{"titulo": "Gastos do ano", "sql": "SELECT 7"}]});
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    serde_json::from_value(body).unwrap()
}
fn text(body: &Value, message: usize) -> &str {
    body["messages"][message]["content"].as_str().unwrap()
}

#[tokio::test]
async fn writes_the_query_with_the_context_and_runs_it() {
    let (data, data_server) = serve(vec![context(), (200, json!({"linhas": [[1]]}))]);
    let (model, model_server) = serve(vec![written("SELECT 1;", "repetido")]);
    let client = HttpClient::new(&model, None)
        .unwrap()
        .with_effort(Some("low".into()));
    let answer = ask(
        &Data::new(&data).unwrap(),
        &client,
        "m",
        &question(json!({})),
    )
    .await
    .unwrap();
    assert_eq!(answer.codigo, "SELECT 1");
    assert_eq!(answer.aviso, "");
    assert_eq!(answer.resultado.unwrap(), json!({"linhas": [[1]]}));
    let asked = &model_server.join().unwrap()[0].1;
    assert_eq!(asked["reasoning_effort"], "low");
    assert!(text(asked, 0).contains("Hoje é 2026-12-30.\n\nCatálogo:\nmeu.gastos"));
    assert!(text(asked, 1).contains("\"Gastos do ano\":\nSELECT 7"));
    assert!(text(asked, 1).contains("Pedido: e só no cartão?"));
    assert!(text(asked, 1).ends_with("meu.gastos.conta = 'Cartão'"));
    assert_eq!(data_server.join().unwrap()[1].1, json!({"sql": "SELECT 1"}));
}

#[tokio::test]
async fn fixes_once_and_then_shows_the_error() {
    let (data, data_server) = serve(vec![context(), refused(), refused()]);
    let (model, model_server) = serve(vec![
        written("SELECT valo", ""),
        written("SELECT valo2", ""),
    ]);
    let client = HttpClient::new(&model, None).unwrap();
    let answer = ask(
        &Data::new(&data).unwrap(),
        &client,
        "m",
        &question(json!({"codigo": "SELECT antigo", "erro": "falhou", "conversa": [{"pedido": "o que faz?", "resposta": "Soma."}]})),
    )
    .await
    .unwrap();
    assert_eq!(answer.codigo, "SELECT valo2");
    assert_eq!(answer.erro.as_deref(), Some("Coluna valo não existe"));
    assert!(answer.resultado.is_none());
    let asked = model_server.join().unwrap();
    assert!(text(&asked[0].1, 1).contains("SELECT antigo"));
    assert!(text(&asked[0].1, 1).contains("deixe sql vazio e responda em aviso"));
    assert!(text(&asked[0].1, 1).contains("pediu: o que faz?\nVocê respondeu: Soma."));
    assert!(text(&asked[0].1, 1).contains("A resposta foi:\nfalhou"));
    assert!(text(&asked[1].1, 3).contains("Coluna valo não existe"));
    data_server.join().unwrap();
}

#[tokio::test]
async fn says_when_the_data_does_not_exist_and_runs_nothing() {
    let (data, data_server) = serve(vec![context()]);
    let (model, _) = serve(vec![written(" ", "Não há dados de sono.")]);
    let client = HttpClient::new(&model, None).unwrap();
    let answer = ask(
        &Data::new(&data).unwrap(),
        &client,
        "m",
        &question(json!({})),
    )
    .await
    .unwrap();
    assert_eq!(answer.aviso, "Não há dados de sono.");
    assert!(answer.codigo.is_empty() && answer.resultado.is_none());
    assert_eq!(data_server.join().unwrap().len(), 1);
}

#[tokio::test]
async fn writes_python_and_fixes_an_error_that_comes_with_the_output() {
    let failed = (
        200,
        json!({"linhas": [], "saida": "", "erro": "Linha 2: KeyError: 'valo'"}),
    );
    let (data, data_server) = serve(vec![context(), failed, (200, json!({"linhas": [[1]]}))]);
    let python = |code: &str| {
        let content = json!({"leitura": "", "titulo": "", "codigo": code, "aviso": ""});
        (
            200,
            json!({"choices": [{"message": {"content": content.to_string()}, "finish_reason": "stop"}]}),
        )
    };
    let (model, model_server) = serve(vec![python("errado"), python("certo")]);
    let client = HttpClient::new(&model, None).unwrap();
    let question = question(json!({"linguagem": "python", "codigo": "antigo"}));
    let answer = ask(&Data::new(&data).unwrap(), &client, "m", &question)
        .await
        .unwrap();
    assert_eq!(answer.codigo, "certo");
    assert_eq!(answer.resultado.unwrap(), json!({"linhas": [[1]]}));
    let asked = model_server.join().unwrap();
    assert!(text(&asked[0].1, 0).contains("import ailab"));
    assert!(text(&asked[0].1, 1).contains("Mude este código"));
    assert!(text(&asked[1].1, 3).contains("Linha 2: KeyError"));
    let ran = data_server.join().unwrap();
    assert_eq!(ran[1], ("/v1/python".into(), json!({"codigo": "errado"})));
}
