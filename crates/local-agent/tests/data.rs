use local_agent::data::{Data, Export, Pipelines, Workspace};
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
};

/// Answers one request and returns what it received.
fn answer(status: &str, body: &str) -> (String, thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let reply = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = String::new();
        let mut buffer = [0; 1024];
        while !request.contains("\r\n\r\n")
            || ((request.starts_with("PUT") || request.starts_with("POST"))
                && !request.ends_with('}'))
        {
            let size = stream.read(&mut buffer).unwrap();
            request.push_str(std::str::from_utf8(&buffer[..size]).unwrap());
        }
        stream.write_all(reply.as_bytes()).unwrap();
        request
    });
    (address, server)
}

#[tokio::test]
async fn sends_the_choice_and_returns_the_concept() {
    let (address, server) = answer("200 OK", r#"{"id":"meu.gastos"}"#);
    let concept = Data::new(&address)
        .unwrap()
        .decide("meu.gastos", "compra")
        .await
        .unwrap();
    assert_eq!(concept, json!({"id": "meu.gastos"}));
    let request = server.join().unwrap();
    assert!(request.starts_with("PUT /v1/itens/meu.gastos/decisao "));
    assert!(request.ends_with(r#"{"opcao":"compra"}"#));
}

#[tokio::test]
async fn shows_the_reason_given_by_the_service() {
    let (address, server) = answer(
        "504 Gateway Timeout",
        r#"{"erro":{"codigo":"demorou","mensagem":"A leitura demorou demais."}}"#,
    );
    let error = Data::new(&address).unwrap().catalog().await.unwrap_err();
    assert_eq!(error.message, "A leitura demorou demais.");
    server.join().unwrap();
}

#[tokio::test]
async fn tells_a_conflict_apart_from_other_refusals() {
    let (address, server) = answer(
        "409 Conflict",
        r#"{"erro":{"codigo":"conflito","mensagem":"Mudou em outra janela."}}"#,
    );
    let save = serde_json::from_value::<Workspace>(
        json!({"action": "save_notebook", "id": "a-1", "input": {"revisao": 1}}),
    );
    let error = Data::new(&address)
        .unwrap()
        .workspace(save.unwrap())
        .await
        .unwrap_err();
    assert_eq!(error.code, "conflict");
    assert!(server.join().unwrap().starts_with("PUT /v1/notebooks/a-1 "));
}

#[tokio::test]
async fn routes_ontology_actions_to_the_data_service() {
    let cases = [
        (
            json!({"action": "ontology_list"}),
            "GET /v1/ontologias ",
            None,
        ),
        (
            json!({"action": "ontology_create", "input": {"nome": "Mapa"}}),
            "POST /v1/ontologias ",
            Some(json!({"nome": "Mapa"})),
        ),
        (
            json!({"action": "ontology_save", "id": "mapa", "input": {"revisao": 1, "conceitos": []}}),
            "PUT /v1/ontologias/mapa ",
            Some(json!({"revisao": 1, "conceitos": []})),
        ),
        (
            json!({"action": "ontology_delete", "id": "mapa"}),
            "DELETE /v1/ontologias/mapa ",
            None,
        ),
    ];
    for (action, route, body) in cases {
        let (address, server) = answer("200 OK", r#"{"id":"mapa"}"#);
        let result = Data::new(&address)
            .unwrap()
            .pipelines(serde_json::from_value(action).unwrap())
            .await
            .unwrap();
        assert_eq!(result, json!({"id":"mapa"}));
        let request = server.join().unwrap();
        assert!(request.starts_with(route), "{request}");
        let (_, sent) = request.split_once("\r\n\r\n").unwrap();
        if let Some(body) = body {
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(sent).unwrap(),
                body
            );
        } else {
            assert!(sent.is_empty());
        }
    }
}

#[tokio::test]
async fn asks_for_a_file_of_a_stage_by_its_path() {
    let (address, server) = answer("200 OK", r#"{"formato":"csv"}"#);
    let data = Data::new(&address).unwrap();
    let ask = |request| serde_json::from_value::<Pipelines>(request).unwrap();
    let file = data
        .pipelines(ask(
            json!({"action": "file", "source": "loja", "stage": "bronze", "file": "a b/ç&x=1.csv"}),
        ))
        .await
        .unwrap();
    assert_eq!(file, json!({"formato": "csv"}));
    assert!(server
        .join()
        .unwrap()
        .starts_with("GET /v1/pipelines/loja/bronze/arquivo?caminho=a+b%2F%C3%A7%26x%3D1.csv "));
    for request in [
        json!({"action": "files", "source": "loja", "stage": "../fontes"}),
        json!({"action": "start", "source": "loja/bronze"}),
    ] {
        let refused = data.pipelines(ask(request)).await.unwrap_err();
        assert_eq!(refused.code, "invalid_arguments");
    }
}

#[tokio::test]
async fn refuses_other_hosts_and_paths() {
    assert!(Data::new("http://192.0.2.1:80").is_err());
    let data = Data::new("http://127.0.0.1:9").unwrap();
    for id in ["", "../health", "meu.gastos/decisao", "a?b", "..", "a%2fb"] {
        assert_eq!(data.item(id).await.unwrap_err().code, "invalid_arguments");
    }
}

#[tokio::test]
async fn keeps_a_download_only_when_it_arrives_whole() {
    let folder = std::env::temp_dir().join(format!("ai-lab-baixar-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let target = folder.join("gastos.csv");
    let export = Export {
        code: "SELECT 1".into(),
        language: "sql".into(),
        format: "csv".into(),
    };
    let (address, server) = answer("200 OK", "n\r\n1\r\n");
    let data = Data::new(&address).unwrap();
    data.download(&export, &target).await.unwrap();
    assert!(server
        .join()
        .unwrap()
        .starts_with("POST /v1/consulta/arquivo "));
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "n\r\n1\r\n");

    let (address, _server) = answer(
        "413 Payload Too Large",
        r#"{"erro":{"codigo":"grande_demais","mensagem":"Baixe em CSV."}}"#,
    );
    let data = Data::new(&address).unwrap();
    let error = data.download(&export, &target).await.unwrap_err();
    assert_eq!(error.message, "Baixe em CSV.");

    // The connection drops before the promised size.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let _ = stream.read(&mut [0; 4096]).unwrap();
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\nmetade")
            .unwrap();
    });
    let data = Data::new(&address).unwrap();
    data.download(&export, &target).await.unwrap_err();
    server.join().unwrap();
    let left: Vec<_> = std::fs::read_dir(&folder)
        .unwrap()
        .map(|file| file.unwrap().file_name())
        .collect();
    assert_eq!(left, ["gastos.csv"]);
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "n\r\n1\r\n");
    std::fs::remove_dir_all(&folder).unwrap();
}
