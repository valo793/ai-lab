use crate::{
    attachments::{Attachment, Attachments},
    audit::Audit,
    changes::Change,
    context::Turn,
    model::ModelClient,
    paths::Root,
    processes::{Cancellation, Programs},
    Error, Result,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard, OnceLock,
    },
    time::Instant,
};
use tokio::sync::{mpsc, oneshot};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
pub(crate) fn id() -> String {
    NEXT_ID.fetch_add(1, Ordering::Relaxed).to_string()
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Permissions {
    pub edit: bool,
    pub execute: bool,
    pub trusted_project: bool,
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approve,
    Deny,
}

#[derive(Serialize)]
pub struct Event {
    pub session_id: String,
    pub task_id: String,
    pub seq: u64,
    #[serde(rename = "type")]
    pub kind: &'static str,
    #[serde(flatten)]
    pub data: Value,
}

pub(crate) struct Active {
    pub id: String,
    pub cancel: Cancellation,
}

pub(crate) struct State {
    pub(crate) closed: bool,
    pub permissions: Permissions,
    pub active: Option<Active>,
    pub approvals: HashMap<String, oneshot::Sender<Decision>>,
    pub changes: HashMap<String, (String, Change)>,
    pub programs: Programs,
    pub history: Vec<Turn>,
}

impl State {
    pub fn changed_by(&self, task_id: &str) -> Vec<&str> {
        let mut paths: Vec<_> = self
            .changes
            .values()
            .filter(|(task, _)| task == task_id)
            .map(|(_, change)| change.preview.path.as_str())
            .collect();
        paths.sort_unstable();
        paths.dedup();
        paths
    }
}

#[derive(Clone)]
pub struct Session(Arc<Inner>);

struct Inner {
    id: String,
    root: OnceLock<Root>,
    state: Mutex<State>,
    events: Mutex<(u64, mpsc::UnboundedSender<Event>)>,
    audit: Audit,
}

impl Drop for Inner {
    fn drop(&mut self) {
        if let Ok(state) = self.state.get_mut() {
            if let Some(active) = &state.active {
                active.cancel.cancel();
            }
        }
    }
}

impl Session {
    pub fn open_session(
        root: &Path,
        audit_directory: &Path,
    ) -> Result<(Self, mpsc::UnboundedReceiver<Event>)> {
        Self::open(Some(root), audit_directory)
    }

    pub fn open(
        root: Option<&Path>,
        audit_directory: &Path,
    ) -> Result<(Self, mpsc::UnboundedReceiver<Event>)> {
        let root = root.map(Root::open).transpose()?;
        let audit = Audit::open(root.as_ref(), audit_directory)?;
        let programs = root.as_ref().map(Programs::discover).unwrap_or_default();
        let (sender, receiver) = mpsc::unbounded_channel();
        Ok((
            Self(Arc::new(Inner {
                id: id(),
                root: root.map(OnceLock::from).unwrap_or_default(),
                audit,
                events: Mutex::new((0, sender)),
                state: Mutex::new(State {
                    closed: false,
                    permissions: Permissions::default(),
                    active: None,
                    approvals: HashMap::new(),
                    changes: HashMap::new(),
                    programs,
                    history: Vec::new(),
                }),
            })),
            receiver,
        ))
    }

    /// Continues a saved conversation: the model hears about its earlier requests.
    pub fn remember(&self, turns: Vec<Turn>) -> Result<()> {
        self.open_state()?.history = turns;
        Ok(())
    }

    pub fn session_id(&self) -> &str {
        &self.0.id
    }
    pub fn root(&self) -> Option<&Root> {
        self.0.root.get()
    }

    pub fn require_root(&self) -> Result<&Root> {
        self.root()
            .ok_or_else(|| Error::new("denied", "Escolha uma pasta para usar ferramentas"))
    }

    pub fn attach_root(&self, path: &Path) -> Result<Permissions> {
        let mut state = self.open_state()?;
        if state.active.is_some() || self.root().is_some() {
            return Err(Error::new(
                "denied",
                "Não é possível adicionar uma pasta a esta sessão",
            ));
        }
        let root = Root::open(path)?;
        self.audit().check_project(&root)?;
        let programs = Programs::discover(&root);
        self.0
            .root
            .set(root)
            .map_err(|_| Error::new("denied", "A sessão já tem pasta"))?;
        state.programs = programs;
        state.permissions = Permissions::default();
        Ok(state.permissions)
    }
    pub fn permissions(&self) -> Result<Permissions> {
        Ok(self.open_state()?.permissions)
    }
    pub(crate) fn audit(&self) -> &Audit {
        &self.0.audit
    }

    pub(crate) fn state(&self) -> MutexGuard<'_, State> {
        self.0
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn open_state(&self) -> Result<MutexGuard<'_, State>> {
        let state = self.state();
        if state.closed {
            return Err(Error::new("session_closed", "Sessão encerrada"));
        }
        Ok(state)
    }

    pub(crate) fn emit(&self, task_id: &str, kind: &'static str, data: Value) {
        let mut stream = self
            .0
            .events
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        stream.0 += 1;
        let _ = stream.1.send(Event {
            session_id: self.0.id.clone(),
            task_id: task_id.to_owned(),
            seq: stream.0,
            kind,
            data,
        });
    }

    pub fn set_permissions(&self, permissions: Permissions) -> Result<()> {
        let mut state = self.open_state()?;
        if permissions.edit || permissions.execute || permissions.trusted_project {
            self.require_root()?;
        }
        let old = state.permissions;
        if (old.edit && !permissions.edit)
            || (old.execute && !permissions.execute)
            || (old.trusted_project && !permissions.trusted_project)
        {
            if let Some(active) = &state.active {
                active.cancel.cancel();
            }
            state.approvals.clear();
        }
        state.permissions = permissions;
        Ok(())
    }

    pub fn allow_program(&self, name: &str, executable: &Path) -> Result<()> {
        let mut state = self.open_state()?;
        if state.active.is_some() {
            return Err(Error::new("denied", "Lista indisponível durante a tarefa"));
        }
        state.programs.allow(self.require_root()?, name, executable)
    }

    pub fn start_task(
        &self,
        prompt: String,
        model: String,
        client: Arc<dyn ModelClient>,
    ) -> Result<String> {
        self.start_task_with_attachments(prompt, model, client, Vec::new(), false)
    }

    pub fn start_task_with_attachments(
        &self,
        prompt: String,
        model: String,
        client: Arc<dyn ModelClient>,
        attachments: Vec<Attachment>,
        images: bool,
    ) -> Result<String> {
        let attachments = Attachments::validate(attachments, images)?;
        let runtime = tokio::runtime::Handle::try_current()
            .map_err(|_| Error::new("io", "Runtime Tokio indisponível"))?;
        let mut state = self.open_state()?;
        if state.active.is_some() {
            return Err(Error::new("denied", "Já há uma tarefa na sessão"));
        }
        let task_id = id();
        let cancel = Cancellation::default();
        state.active = Some(Active {
            id: task_id.clone(),
            cancel: cancel.clone(),
        });
        let session = self.clone();
        let running_id = task_id.clone();
        let events = self
            .0
            .events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .1
            .clone();
        let watch_cancel = cancel.clone();
        let watcher = runtime.spawn(async move {
            events.closed().await;
            watch_cancel.cancel();
        });
        runtime.spawn(async move {
            crate::agent::run(
                session,
                running_id,
                prompt,
                model,
                client,
                cancel,
                attachments,
            )
            .await;
            watcher.abort();
        });
        Ok(task_id)
    }

    pub fn resolve_approval(&self, approval_id: &str, decision: Decision) -> Result<()> {
        let mut state = self.open_state()?;
        let sender = state
            .approvals
            .remove(approval_id)
            .ok_or_else(|| Error::new("not_found", "Aprovação indisponível"))?;
        sender
            .send(decision)
            .map_err(|_| Error::new("not_found", "Aprovação expirada"))
    }

    pub(crate) async fn approve(
        &self,
        task: &str,
        call: &str,
        kind: &str,
        preview: Value,
        cancel: &Cancellation,
    ) -> Result<()> {
        let approval_id = id();
        let (sender, receiver) = oneshot::channel();
        {
            let mut state = self.open_state()?;
            state.approvals.insert(approval_id.clone(), sender);
            let mut data = json!({"approval_id": approval_id, "call_id": call, "kind": kind});
            data[if kind == "command" {
                "command"
            } else {
                "change"
            }] = preview;
            self.emit(task, "approval_requested", data);
        }
        let result = tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(Error::new("cancelled", "Tarefa cancelada")),
            result = receiver => match result {
                Ok(Decision::Approve) => Ok(()),
                _ => Err(Error::new("denied", "O usuário recusou. Não repita este pedido")),
            },
        };
        self.state().approvals.remove(&approval_id);
        result
    }

    pub fn cancel_task(&self, task_id: &str) -> Result<()> {
        let mut state = self.open_state()?;
        let active = state
            .active
            .as_ref()
            .filter(|active| active.id == task_id)
            .ok_or_else(|| Error::new("not_found", "Tarefa indisponível"))?;
        active.cancel.cancel();
        state.approvals.clear();
        Ok(())
    }

    pub fn revert_change(&self, change_id: &str) -> Result<()> {
        let start = Instant::now();
        let mut state = self.open_state()?;
        if !state.permissions.edit {
            return Err(Error::new("denied", "Edição desabilitada"));
        }
        let (task, change) = state
            .changes
            .get(change_id)
            .ok_or_else(|| Error::new("not_found", "Mudança indisponível"))?;
        let result = change.revert(self.require_root()?);
        let log = self.audit().record(
            "revert_change",
            Some(&change.preview.path),
            "requested",
            result.as_ref().err().map_or("ok", |error| error.code),
            start.elapsed().as_millis(),
        );
        result?;
        self.emit(
            task,
            "change_reverted",
            json!({"change_id": change_id, "path": change.preview.path}),
        );
        state.changes.remove(change_id);
        log
    }

    pub fn close_session(&self) -> Result<()> {
        let mut state = self.state();
        state.closed = true;
        state.permissions = Permissions::default();
        if let Some(active) = state.active.take() {
            active.cancel.cancel();
        }
        state.approvals.clear();
        state.changes.clear();
        state.history.clear();
        Ok(())
    }
}
