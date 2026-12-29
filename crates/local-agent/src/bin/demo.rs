use local_agent::{
    model::{Call, HttpClient, ModelClient, Reply},
    session::{Decision, Permissions, Session},
    Error, Result,
};
use serde_json::{json, Value};
use std::{
    future::Future,
    io::{self, Write},
    path::PathBuf,
    pin::Pin,
    sync::Arc,
};

#[derive(Default)]
struct Args {
    root: Option<PathBuf>,
    task: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    simulated: bool,
    yes: bool,
    accept_data_exposure: bool,
}

impl Args {
    fn parse() -> Result<Self> {
        let mut args = Self::default();
        let mut input = std::env::args().skip(1);
        while let Some(arg) = input.next() {
            let required = || Error::new("invalid_arguments", format!("Falta o valor de {arg}"));
            match arg.as_str() {
                "--root" => args.root = Some(input.next().ok_or_else(required)?.into()),
                "--task" => args.task = Some(input.next().ok_or_else(required)?),
                "--base-url" => args.base_url = Some(input.next().ok_or_else(required)?),
                "--model" => args.model = Some(input.next().ok_or_else(required)?),
                "--simulated" => args.simulated = true,
                "--yes" => args.yes = true,
                "--accept-data-exposure" => args.accept_data_exposure = true,
                _ => {
                    return Err(Error::new(
                        "invalid_arguments",
                        format!("Opção desconhecida: {arg}"),
                    ))
                }
            }
        }
        Ok(args)
    }
}

fn ask(prompt: &str) -> bool {
    eprint!("{prompt} [s/N] ");
    let _ = io::stderr().flush();
    let mut response = String::new();
    io::stdin().read_line(&mut response).is_ok()
        && matches!(response.trim().to_ascii_lowercase().as_str(), "s" | "sim")
}

struct Script;

impl ModelClient for Script {
    fn simulated(&self) -> bool {
        true
    }

    fn complete<'a>(
        &'a self,
        _: &'a str,
        messages: &'a [Value],
        _project_tools: bool,
    ) -> Pin<Box<dyn Future<Output = Result<Reply>> + Send + 'a>> {
        Box::pin(async move {
            let call = |id, name, args| {
                Ok(Reply {
                    content: None,
                    tool_calls: vec![Call::new(id, name, args)],
                })
            };
            let done = |text: &str| {
                Ok(Reply {
                    content: Some(text.to_owned()),
                    tool_calls: vec![],
                })
            };
            let Some(last) = messages.last().filter(|msg| msg["role"] == "tool") else {
                return call(
                    "before",
                    "run_command",
                    json!({"program":"node","args":["test.cjs"]}),
                );
            };
            let result: Value = serde_json::from_str(last["content"].as_str().unwrap_or_default())
                .map_err(|_| Error::new("io", "Resultado de ferramenta incompatível"))?;
            if result["ok"] != true {
                return done(&format!("Ferramenta recusada: {}", result["error"]["code"]));
            }
            match last["tool_call_id"].as_str() {
                Some("before") if result["exit_code"] == 0 => done("O teste já passa."),
                Some("before")
                    if result["stderr"]
                        .as_str()
                        .is_some_and(|s| s.contains("AG01: total incorreto")) =>
                {
                    call(
                        "search",
                        "search_files",
                        json!({"kind":"content","query":"return price - fee"}),
                    )
                }
                Some("search")
                    if result["matches"].as_array().is_some_and(|matches| {
                        matches.iter().any(|m| m["path"] == "total.cjs")
                    }) =>
                {
                    call("read", "read_file", json!({"path":"total.cjs"}))
                }
                Some("read")
                    if result["content"]
                        .as_str()
                        .is_some_and(|s| s.contains("return price - fee")) =>
                {
                    call(
                        "edit",
                        "edit_file",
                        json!({
                            "path":"total.cjs","base_sha256":result["sha256"],
                            "edits":[{"old_text":"return price - fee","new_text":"return price + fee"}]
                        }),
                    )
                }
                Some("edit") => call(
                    "after",
                    "run_command",
                    json!({"program":"node","args":["test.cjs"]}),
                ),
                Some("after") if result["exit_code"] == 0 => {
                    done("O teste local passou após a edição.")
                }
                Some("after") => done("O teste local continuou falhando."),
                _ => done("O roteiro não encontrou a falha esperada no projeto AG01."),
            }
        })
    }
}

async fn demo() -> Result<()> {
    let args = Args::parse()?;
    let root = args
        .root
        .ok_or_else(|| Error::new("invalid_arguments", "Informe --root"))?;
    let task = args
        .task
        .ok_or_else(|| Error::new("invalid_arguments", "Informe --task"))?;
    let model = if args.simulated {
        args.model.unwrap_or_else(|| "roteiro-ag01".into())
    } else {
        args.model
            .ok_or_else(|| Error::new("invalid_arguments", "Informe --model"))?
    };
    let client: Arc<dyn ModelClient> = if args.simulated {
        Arc::new(Script)
    } else {
        Arc::new(
            HttpClient::new(
                &args
                    .base_url
                    .ok_or_else(|| Error::new("invalid_arguments", "Informe --base-url"))?,
                std::env::var("AI_LAB_API_KEY").ok(),
            )?
            .with_effort(std::env::var("AI_LAB_EFFORT").ok())
            .with_exposure_accepted(args.accept_data_exposure),
        )
    };
    let (session, mut events) = Session::open_session(&root, &std::env::temp_dir())?;
    let automatic = args.yes;
    if automatic
        && !session
            .require_root()?
            .resolve(Some(".ai-lab-descartavel"), false)
            .is_ok_and(|path| path.is_file())
    {
        return Err(Error::new(
            "denied",
            "--yes exige um arquivo .ai-lab-descartavel na raiz",
        ));
    }
    let edit = automatic || ask("Permitir propostas de mudanças nesta sessão?");
    let execute = automatic || ask("Permitir solicitações de execução nesta sessão?");
    let trusted_project = execute
        && (automatic || ask("Você confia neste projeto? Processos têm o alcance da sua conta."));
    session.set_permissions(Permissions {
        edit,
        execute,
        trusted_project,
    })?;
    let task_id = session.start_task(task, model, client)?;
    let interrupt = tokio::signal::ctrl_c();
    tokio::pin!(interrupt);
    let mut interrupted = false;
    loop {
        let event = tokio::select! {
            result = &mut interrupt, if !interrupted => {
                result?;
                interrupted = true;
                let _ = session.cancel_task(&task_id);
                continue;
            }
            event = events.recv() => event,
        };
        let Some(event) = event else {
            return Err(Error::new("io", "Canal de eventos fechado"));
        };
        println!(
            "{}",
            serde_json::to_string(&event).map_err(|_| Error::new("io", "Evento inválido"))?
        );
        if event.kind == "approval_requested" {
            let approval = event.data["approval_id"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let is_command = event.data["kind"] == "command";
            let ui = session.clone();
            if is_command {
                eprintln!("O processo tem o alcance da sua conta.");
            }
            if automatic {
                let _ = ui.resolve_approval(&approval, Decision::Approve);
            } else {
                std::thread::spawn(move || {
                    let decision = if ask("Aprovar esta operação?") {
                        Decision::Approve
                    } else {
                        Decision::Deny
                    };
                    let _ = ui.resolve_approval(&approval, decision);
                });
            }
        } else if event.kind == "task_finished" {
            session.close_session()?;
            return if event.data["status"] == "completed" {
                Ok(())
            } else {
                Err(Error::new(
                    "io",
                    event.data["message"]
                        .as_str()
                        .unwrap_or("Tarefa interrompida"),
                ))
            };
        }
    }
}

#[tokio::main]
async fn main() {
    if let Err(err) = demo().await {
        eprintln!("{err}");
        std::process::exit(1);
    }
}
