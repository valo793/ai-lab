#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dictation;
mod preview;
mod simulated;
mod update;

use local_agent::{
    analyst::{self, Answer, Language, Lookup, Question},
    conversations::{Conversations, Draft, Page, Saved},
    data::{Data, Export, Pipelines, Workspace},
    model::{CustomModels, DataPolicy, HttpClient, ModelClient, ModelInfo},
    session::{Access, Decision, Session},
    tunnels::{Connection, Service, Target, Tunnels},
    Error, Turn,
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    path::PathBuf,
    pin::Pin,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

const SIMULATED_MODEL: &str = "Roteiro simulado";
const DEFAULT_URL: &str = "http://127.0.0.1:10100/inference/v1";
const READY: Duration = Duration::from_secs(12);
const ADDRESSES: [(Service, &str, &str); 4] = [
    (Service::Ia, "AI_LAB_BASE_URL", "/inference/v1"),
    (Service::Modelos, "AI_LAB_EXTERNAL_URL", "/v1"),
    (Service::Conversas, "AI_LAB_CONVERSAS_URL", ""),
    (Service::Dados, "AI_LAB_DADOS_URL", ""),
];

#[derive(Default)]
struct App {
    /// Folders the user picked in the native dialog. The page cannot add to it.
    picked: Mutex<HashSet<String>>,
    sessions: Mutex<HashMap<String, Session>>,
    previews: Mutex<preview::Previews>,
    updates: Mutex<update::Updates>,
    dictation: dictation::Dictation,
    /// Stops the question being answered in the notebook.
    asking: Mutex<Option<Box<dyn Fn() + Send>>>,
}

#[derive(Serialize)]
struct Failure {
    code: &'static str,
    message: String,
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self {
            code: error.code,
            message: error.message,
        }
    }
}

type Reply<T> = Result<T, Failure>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn missing() -> Failure {
    Error::new("not_found", "Item indisponível").into()
}

fn simulated() -> bool {
    std::env::var_os("AI_LAB_SIMULADO").is_some_and(|value| value == "1")
}

fn address(tunnels: &Tunnels, service: Service) -> Option<String> {
    let (_, var, path) = ADDRESSES.iter().find(|(id, _, _)| *id == service).unwrap();
    std::env::var(var)
        .ok()
        .or_else(|| tunnels.url(service).map(|url| url + path))
}

async fn http_client(tunnels: &Tunnels) -> Result<HttpClient, Error> {
    tunnels.ready(Service::Ia, READY).await;
    let url = address(tunnels, Service::Ia).unwrap_or_else(|| DEFAULT_URL.into());
    HttpClient::new(&url, std::env::var("AI_LAB_API_KEY").ok())
}

/// Marks the models that come from `AI_LAB_EXTERNAL_URL`, so nothing the servers report can hide where the data goes.
const EXTERNAL: &str = "externo:";

fn external_client(tunnels: &Tunnels) -> Option<Result<HttpClient, Error>> {
    let url = address(tunnels, Service::Modelos)?;
    Some(HttpClient::local_external(&url))
}

async fn external_models(app: AppHandle) -> Result<Vec<ModelInfo>, Error> {
    let tunnels = app.state::<Tunnels>();
    tunnels
        .ready(Service::Modelos, Duration::from_secs(2))
        .await;
    let Some(client) = external_client(&tunnels) else {
        return Ok(vec![]);
    };
    let mut models = client?.models().await?;
    for model in &mut models {
        model.id.insert_str(0, EXTERNAL);
        model.data_policy.get_or_insert_with(DataPolicy::unknown);
    }
    Ok(models)
}

impl App {
    fn session(&self, id: &str) -> Reply<Session> {
        lock(&self.sessions).get(id).cloned().ok_or_else(missing)
    }

    /// Approval, task and change ids are unique across sessions; the owner is the one that knows the id.
    fn owner(&self, action: impl Fn(&Session) -> Result<(), Error>) -> Reply<()> {
        let sessions: Vec<_> = lock(&self.sessions).values().cloned().collect();
        for session in sessions {
            match action(&session) {
                Err(error) if error.code == "not_found" => (),
                result => return result.map_err(Into::into),
            }
        }
        Err(missing())
    }

    fn close_all(&self) {
        for (_, session) in lock(&self.sessions).drain() {
            lock(&self.previews).close_session(session.session_id());
            let _ = session.close_session();
        }
    }
}

/// Debug builds only: a throwaway folder may replace the dialog in automated tests.
fn test_folder() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let folder = PathBuf::from(std::env::var_os("AI_LAB_PASTA_TESTE")?);
    folder
        .join(".ai-lab-descartavel")
        .is_file()
        .then_some(folder)
}

#[tauri::command]
async fn select_root(
    app: AppHandle,
    state: State<'_, App>,
    start: Option<String>,
) -> Reply<Option<String>> {
    let folder = match test_folder() {
        Some(folder) => Some(folder),
        None => {
            let mut dialog = app.dialog().file().set_title("Escolher a pasta do projeto");
            if let Some(start) = start.map(PathBuf::from).filter(|path| path.is_dir()) {
                dialog = dialog.set_directory(start);
            }
            dialog
                .blocking_pick_folder()
                .and_then(|folder| folder.into_path().ok())
        }
    };
    let Some(folder) = folder else {
        return Ok(None);
    };
    let folder = folder.to_string_lossy().into_owned();
    lock(&state.picked).insert(folder.clone());
    Ok(Some(folder))
}

#[derive(Serialize)]
struct Opened {
    session_id: String,
    root: Option<String>,
    access: Access,
}

#[tauri::command(rename_all = "snake_case")]
async fn open_session(
    app: AppHandle,
    state: State<'_, App>,
    root: Option<String>,
    history: Option<Vec<Turn>>,
    access: Option<Access>,
) -> Reply<Opened> {
    if root
        .as_ref()
        .is_some_and(|path| !lock(&state.picked).contains(path))
    {
        return Err(Error::new("outside_root", "Escolha a pasta pelo seletor do Windows").into());
    }
    let audit = app
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::new("io", "Pasta de registros indisponível"))?
        .join("auditoria");
    std::fs::create_dir_all(&audit).map_err(Error::from)?;
    let (session, mut events) = Session::open(root.as_deref().map(std::path::Path::new), &audit)?;
    session.remember(history.unwrap_or_default())?;
    session.set_access(access.unwrap_or_default())?;
    let opened = Opened {
        session_id: session.session_id().to_owned(),
        root,
        access: session.access()?,
    };
    lock(&state.sessions).insert(opened.session_id.clone(), session);
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            let _ = app.emit_to("main", "agent-event", &event);
        }
    });
    Ok(opened)
}

#[tauri::command(rename_all = "snake_case")]
fn attach_root(
    state: State<'_, App>,
    session_id: String,
    root: String,
    access: Option<Access>,
) -> Reply<Opened> {
    if !lock(&state.picked).contains(&root) {
        return Err(Error::new("outside_root", "Escolha a pasta pelo seletor do Windows").into());
    }
    let access = access.unwrap_or_default();
    state
        .session(&session_id)?
        .attach_root(std::path::Path::new(&root), access)?;
    Ok(Opened {
        session_id,
        root: Some(root),
        access,
    })
}

#[tauri::command(rename_all = "snake_case")]
fn set_access(state: State<'_, App>, session_id: String, access: Access) -> Reply<()> {
    Ok(state.session(&session_id)?.set_access(access)?)
}

#[derive(Serialize)]
struct Started {
    task_id: String,
}

#[tauri::command(rename_all = "snake_case")]
async fn start_task(
    app: AppHandle,
    state: State<'_, App>,
    tunnels: State<'_, Tunnels>,
    session_id: String,
    prompt: String,
    model: String,
    effort: Option<String>,
    data_exposure_accepted: Option<bool>,
    attachments: Option<Vec<local_agent::attachments::Attachment>>,
    today: Option<String>,
) -> Reply<Started> {
    let accepted = data_exposure_accepted == Some(true);
    let outside = model.strip_prefix(EXTERNAL).map(str::to_owned);
    let session = state.session(&session_id)?;
    session.check_model(outside.is_some())?;
    if outside.is_some() && !accepted {
        return Err(Error::new(
            "data_exposure_not_accepted",
            "Confirme que os dados podem sair da sua rede",
        )
        .into());
    }
    let attachments = attachments.unwrap_or_default();
    let model_id = outside.as_deref().unwrap_or(&model);
    let mut images = false;
    let client: Arc<dyn ModelClient> = if simulated() {
        Arc::new(simulated::Script)
    } else {
        let client = match &outside {
            Some(_) => {
                tunnels.ready(Service::Modelos, READY).await;
                external_client(&tunnels).ok_or_else(missing)??
            }
            None => http_client(&tunnels).await?,
        };
        let client = client.with_effort(effort).with_exposure_accepted(accepted);
        session.check_model(client.leaves_network())?;
        if client.remote() && !accepted {
            return Err(Error::new(
                "data_exposure_not_accepted",
                "Confirme o envio dos dados e anexos para fora da rede",
            )
            .into());
        }
        if attachments
            .iter()
            .any(local_agent::attachments::Attachment::is_image)
        {
            images = client
                .models()
                .await?
                .iter()
                .any(|item| item.id == model_id && item.images);
        }
        Arc::new(client)
    };
    let lookup: Option<Arc<dyn Lookup>> = today
        .filter(|today| !today.trim().is_empty())
        .filter(|_| {
            !client.leaves_network()
                && !client.simulated()
                && (address(&tunnels, Service::Dados).is_some()
                    || tunnels.target(Service::Dados).is_some())
        })
        .map(|today| {
            Arc::new(ChatLookup {
                app,
                model: model_id.to_owned(),
                today,
            }) as Arc<dyn Lookup>
        });
    Ok(Started {
        task_id: session.start_task_with_attachments(
            prompt,
            model_id.to_owned(),
            client,
            attachments,
            images,
            lookup,
        )?,
    })
}

#[tauri::command(rename_all = "snake_case")]
fn resolve_approval(state: State<'_, App>, approval_id: String, decision: Decision) -> Reply<()> {
    state.owner(|session| session.resolve_approval(&approval_id, decision))
}

#[tauri::command(rename_all = "snake_case")]
fn cancel_task(state: State<'_, App>, task_id: String) -> Reply<()> {
    state.owner(|session| session.cancel_task(&task_id))
}

#[tauri::command(rename_all = "snake_case")]
fn revert_change(state: State<'_, App>, change_id: String) -> Reply<()> {
    state.owner(|session| session.revert_change(&change_id))
}

#[tauri::command(rename_all = "snake_case")]
fn close_session(state: State<'_, App>, session_id: String) -> Reply<()> {
    let session = lock(&state.sessions)
        .remove(&session_id)
        .ok_or_else(missing)?;
    lock(&state.previews).close_session(&session_id);
    Ok(session.close_session()?)
}

#[tauri::command]
fn custom_models_enabled(tunnels: State<'_, Tunnels>) -> bool {
    !simulated() && address(&tunnels, Service::Modelos).is_some()
}

async fn custom_models_client(tunnels: &Tunnels) -> Result<HttpClient, Error> {
    tunnels.ready(Service::Modelos, READY).await;
    external_client(tunnels).unwrap_or_else(|| {
        Err(Error::new(
            "io",
            "Configure o serviço local de modelos externos para cadastrar modelos",
        ))
    })
}

#[tauri::command]
async fn list_custom_model_keys(tunnels: State<'_, Tunnels>) -> Reply<serde_json::Value> {
    Ok(custom_models_client(&tunnels)
        .await?
        .custom_models(CustomModels::Keys)
        .await?)
}

#[tauri::command]
async fn discover_custom_models(
    tunnels: State<'_, Tunnels>,
    input: serde_json::Value,
) -> Reply<serde_json::Value> {
    Ok(custom_models_client(&tunnels)
        .await?
        .custom_models(CustomModels::Discover(input))
        .await?)
}

#[tauri::command]
async fn add_custom_model(
    tunnels: State<'_, Tunnels>,
    input: serde_json::Value,
) -> Reply<serde_json::Value> {
    Ok(custom_models_client(&tunnels)
        .await?
        .custom_models(CustomModels::Add(input))
        .await?)
}

#[tauri::command]
async fn remove_custom_model(tunnels: State<'_, Tunnels>, id: String) -> Reply<()> {
    custom_models_client(&tunnels)
        .await?
        .custom_models(CustomModels::Remove(&id))
        .await?;
    Ok(())
}

#[tauri::command]
async fn edit_custom_model(
    tunnels: State<'_, Tunnels>,
    id: String,
    input: serde_json::Value,
) -> Reply<()> {
    custom_models_client(&tunnels)
        .await?
        .custom_models(CustomModels::Edit(&id, input))
        .await?;
    Ok(())
}

#[tauri::command]
async fn restore_models(tunnels: State<'_, Tunnels>) -> Reply<()> {
    custom_models_client(&tunnels)
        .await?
        .custom_models(CustomModels::Restore)
        .await?;
    Ok(())
}

#[tauri::command]
async fn list_models(app: AppHandle, tunnels: State<'_, Tunnels>) -> Reply<Vec<ModelInfo>> {
    if simulated() {
        return Ok(vec![ModelInfo {
            images: false,
            name: None,
            custom: false,
            policy: None,
            id: SIMULATED_MODEL.into(),
            efforts: vec!["low".into(), "medium".into()],
            default_effort: Some("medium".into()),
            data_policy: None,
        }]);
    }
    let outside = tauri::async_runtime::spawn(external_models(app));
    let local = http_client(&tunnels).await?.models().await;
    let outside = outside.await.ok().and_then(Result::ok).unwrap_or_default();
    if outside.is_empty() {
        local.as_ref().map_err(Clone::clone)?;
    }
    let mut models = local.unwrap_or_default();
    // The first model is the one selected when the app opens.
    let target = tunnels.target(Service::Ia);
    if let Some(preferred) = std::env::var("AI_LAB_MODEL")
        .ok()
        .or_else(|| target.as_ref()?.modelo.clone())
    {
        models.sort_by_key(|model| model.id != preferred);
    }
    if let Some(effort) = std::env::var("AI_LAB_EFFORT")
        .ok()
        .or_else(|| target?.esforco)
    {
        for model in &mut models {
            if model.efforts.contains(&effort) {
                model.default_effort = Some(effort.clone());
            }
        }
    }
    models.extend(outside);
    Ok(models)
}

#[tauri::command]
async fn prepare_model(tunnels: State<'_, Tunnels>, model: String) -> Reply<()> {
    if simulated() || model.starts_with(EXTERNAL) {
        return Ok(());
    }
    Ok(http_client(&tunnels).await?.prepare(&model).await?)
}

async fn conversations(tunnels: &Tunnels) -> Reply<Conversations> {
    tunnels.ready(Service::Conversas, READY).await;
    let address = address(tunnels, Service::Conversas)
        .ok_or_else(|| Error::new("unavailable", "Servidor de conversas não configurado"))?;
    Ok(Conversations::new(&address)?)
}

#[tauri::command]
fn conversations_enabled(tunnels: State<'_, Tunnels>) -> bool {
    address(&tunnels, Service::Conversas).is_some()
}

#[tauri::command]
async fn list_conversations(tunnels: State<'_, Tunnels>, before: Option<String>) -> Reply<Page> {
    Ok(conversations(&tunnels)
        .await?
        .list(before.as_deref())
        .await?)
}

#[tauri::command]
async fn load_conversation(tunnels: State<'_, Tunnels>, id: String) -> Reply<Saved> {
    Ok(conversations(&tunnels).await?.load(&id).await?)
}

#[tauri::command]
async fn save_conversation(tunnels: State<'_, Tunnels>, id: String, draft: Draft) -> Reply<u64> {
    Ok(conversations(&tunnels).await?.save(&id, &draft).await?)
}

#[tauri::command]
async fn delete_conversation(tunnels: State<'_, Tunnels>, id: String) -> Reply<()> {
    Ok(conversations(&tunnels).await?.delete(&id).await?)
}

async fn data(tunnels: &Tunnels) -> Result<Data, Error> {
    tunnels.ready(Service::Dados, READY).await;
    let address = address(tunnels, Service::Dados)
        .ok_or_else(|| Error::new("unavailable", "Serviço de dados não configurado"))?;
    Data::new(&address)
}

#[tauri::command]
fn data_enabled(tunnels: State<'_, Tunnels>) -> bool {
    address(&tunnels, Service::Dados).is_some()
}

#[tauri::command]
async fn data_catalog(tunnels: State<'_, Tunnels>) -> Reply<serde_json::Value> {
    Ok(data(&tunnels).await?.catalog().await?)
}

#[tauri::command]
async fn data_item(tunnels: State<'_, Tunnels>, id: String) -> Reply<serde_json::Value> {
    Ok(data(&tunnels).await?.item(&id).await?)
}

#[tauri::command]
async fn pipelines(tunnels: State<'_, Tunnels>, request: Pipelines) -> Reply<serde_json::Value> {
    Ok(data(&tunnels).await?.pipelines(request).await?)
}

#[tauri::command]
async fn decide_concept(
    tunnels: State<'_, Tunnels>,
    id: String,
    option: String,
) -> Reply<serde_json::Value> {
    Ok(data(&tunnels).await?.decide(&id, &option).await?)
}

#[tauri::command]
async fn workspace(tunnels: State<'_, Tunnels>, request: Workspace) -> Reply<serde_json::Value> {
    Ok(data(&tunnels).await?.workspace(request).await?)
}

/// Asks where to keep the file and returns its name, or nothing when the person gives up.
#[tauri::command]
async fn save_result(
    app: AppHandle,
    tunnels: State<'_, Tunnels>,
    name: String,
    export: Export,
) -> Reply<Option<String>> {
    let kind = match export.format.as_str() {
        "csv" => "CSV",
        "xlsx" => "Excel",
        _ => return Err(Error::new("invalid_arguments", "Escolha CSV ou Excel").into()),
    };
    let name = name.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "-");
    let picked = app
        .dialog()
        .file()
        .set_title("Salvar resultado")
        .set_file_name(format!("{name}.{}", export.format))
        .add_filter(kind, &[&export.format])
        .blocking_save_file()
        .and_then(|file| file.into_path().ok());
    let Some(target) = picked else {
        return Ok(None);
    };
    data(&tunnels).await?.download(&export, &target).await?;
    Ok(target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned()))
}

async fn ask_local_data(
    tunnels: &Tunnels,
    question: &Question,
    model: &str,
) -> Result<Answer, Error> {
    let client = http_client(tunnels).await?;
    if model.starts_with(EXTERNAL) || client.leaves_network() {
        return Err(Error::new(
            "data_exposure_not_accepted",
            "Só um modelo da sua rede pode ler os dados",
        ));
    }
    let data = data(tunnels).await?;
    let known = client.models().await?;
    let info = known
        .iter()
        .find(|item| item.id == model)
        .ok_or_else(|| Error::new("not_found", "Este modelo não está mais disponível"))?;
    let client = client.with_effort(quick_effort(info));
    analyst::ask(&data, &client, model, question).await
}

struct ChatLookup {
    app: AppHandle,
    model: String,
    today: String,
}

impl Lookup for ChatLookup {
    fn ask<'a>(
        &'a self,
        question: &'a str,
        python: bool,
    ) -> Pin<Box<dyn Future<Output = Result<Answer, Error>> + Send + 'a>> {
        Box::pin(async move {
            let tunnels = self.app.state::<Tunnels>();
            let question = Question {
                pergunta: question.to_owned(),
                hoje: self.today.clone(),
                anteriores: Vec::new(),
                linguagem: if python {
                    Language::Python
                } else {
                    Language::Sql
                },
                codigo: None,
                erro: None,
                conversa: Vec::new(),
            };
            ask_local_data(&tunnels, &question, &self.model).await
        })
    }
}

/// Low reasoning got the most right in our tests; no reasoning is next for models without it.
fn quick_effort(model: &ModelInfo) -> Option<String> {
    ["low", "none"]
        .into_iter()
        .find(|effort| model.efforts.iter().any(|known| known == effort))
        .map(Into::into)
}

/// Only models of the user's own network: what the data is about never goes outside from here.
#[tauri::command]
async fn ask_data(
    app: AppHandle,
    state: State<'_, App>,
    question: Question,
    model: String,
) -> Reply<Answer> {
    if simulated() {
        return Err(Error::new("unavailable", "O modelo simulado não escreve consultas").into());
    }
    let work = tauri::async_runtime::spawn(async move {
        let tunnels = app.state::<Tunnels>();
        ask_local_data(&tunnels, &question, &model).await
    });
    let handle = work.inner().abort_handle();
    if let Some(stop) = lock(&state.asking).replace(Box::new(move || handle.abort())) {
        stop();
    }
    work.await
        .map_err(|_| Error::new("cancelled", "Pergunta interrompida"))?
        .map_err(Into::into)
}

#[tauri::command]
fn stop_asking(state: State<'_, App>) {
    if let Some(stop) = lock(&state.asking).take() {
        stop();
    }
}

#[tauri::command]
fn connections(tunnels: State<'_, Tunnels>) -> Vec<Connection> {
    tunnels.list()
}

#[tauri::command]
fn save_connection(
    tunnels: State<'_, Tunnels>,
    id: Service,
    target: Option<serde_json::Value>,
) -> Reply<()> {
    let target: Option<Target> = target
        .map(serde_json::from_value)
        .transpose()
        .map_err(|_| {
            Error::new(
                "invalid_arguments",
                "Informe a máquina e uma porta entre 1 e 65535.",
            )
        })?;
    Ok(tunnels.save(id, target)?)
}

#[cfg(windows)]
fn style_title_bar(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            value: *const c_void,
            size: u32,
        ) -> i32;
    }

    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    if let Ok(hwnd) = window.hwnd() {
        // COLORREF uses the layout 0x00BBGGRR.
        for (attribute, color) in [
            (DWMWA_CAPTION_COLOR, 0x0016_1110_u32),
            (DWMWA_TEXT_COLOR, 0x00AB_A09D),
            (DWMWA_BORDER_COLOR, 0x002D_2624),
        ] {
            unsafe {
                DwmSetWindowAttribute(
                    hwnd.0.cast(),
                    attribute,
                    (&color as *const u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(preview::lockdown())
        // The microphone opens only from the app's own button. The preview of a project's page cannot ask for it.
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        .manage(App::default())
        .register_uri_scheme_protocol("previa", preview::serve)
        .setup(|app| {
            let file = app.path().app_local_data_dir()?.join("connections.json");
            let outside: Vec<_> = ADDRESSES
                .iter()
                .filter_map(|(id, var, _)| std::env::var_os(var).map(|_| *id))
                .collect();
            let handle = app.handle().clone();
            let tunnels = tauri::async_runtime::block_on(async {
                Tunnels::open(
                    file,
                    Arc::new(move || {
                        let _ = handle.emit("connections-changed", ());
                    }),
                    &outside,
                    simulated(),
                )
            });
            app.manage(tunnels);
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                style_title_bar(&window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            select_root,
            open_session,
            attach_root,
            set_access,
            start_task,
            preview::read_code,
            preview::open_preview,
            preview::close_preview,
            resolve_approval,
            cancel_task,
            revert_change,
            close_session,
            connections,
            save_connection,
            list_models,
            custom_models_enabled,
            list_custom_model_keys,
            discover_custom_models,
            add_custom_model,
            remove_custom_model,
            edit_custom_model,
            restore_models,
            prepare_model,
            conversations_enabled,
            list_conversations,
            load_conversation,
            save_conversation,
            delete_conversation,
            data_enabled,
            data_catalog,
            data_item,
            pipelines,
            decide_concept,
            workspace,
            save_result,
            ask_data,
            stop_asking,
            dictation::dictation_status,
            dictation::prepare_dictation,
            dictation::transcribe,
            update::app_version,
            update::check_update,
            update::download_update,
            update::apply_update
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Tunnels>().close();
                window.state::<App>().close_all();
            }
        })
        .run(tauri::generate_context!())
        .expect("falha ao iniciar a janela");
}
