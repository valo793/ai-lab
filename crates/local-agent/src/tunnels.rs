use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    net::TcpStream,
    runtime::Handle,
    sync::watch,
    task::JoinHandle,
    time::{sleep, timeout},
};

#[cfg(windows)]
use crate::processes::windows::{Job, TunnelProcess};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Service {
    Ia,
    Conversas,
    Dados,
    Modelos,
}

const SERVICES: [Service; 4] = [
    Service::Ia,
    Service::Dados,
    Service::Conversas,
    Service::Modelos,
];
const STOPPED: &str = "A máquina respondeu, mas o programa nesta porta está desligado.";
const MISSING_SSH: &str = "O OpenSSH não está instalado no Windows.";
const SSH_ERROR: &str = "Não foi possível abrir a conexão SSH.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Target {
    pub maquina: String,
    pub porta: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modelo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub esforco: Option<String>,
}

impl Target {
    fn validate(mut self, service: Service) -> Result<Self> {
        let valid_part = |part: &str| {
            part.as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        };
        if self.maquina.len() > 255
            || !self.maquina.split('@').all(valid_part)
            || self.maquina.matches('@').count() > 1
        {
            return Err(Error::new(
                "invalid_arguments",
                "Informe a máquina no formato usuario@servidor ou servidor.",
            ));
        }
        if self.porta == 0 {
            return Err(Error::new(
                "invalid_arguments",
                "Informe uma porta entre 1 e 65535.",
            ));
        }
        self.modelo = self
            .modelo
            .filter(|value| service == Service::Ia && !value.trim().is_empty());
        self.esforco = self
            .esforco
            .filter(|value| service == Service::Ia && !value.trim().is_empty());
        Ok(self)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Vazia,
    Conectando,
    Ligada,
    Parada,
    Falhou,
    Fora,
}

#[derive(Debug, Serialize)]
pub struct Connection {
    pub id: Service,
    pub maquina: String,
    pub porta: Option<u16>,
    pub estado: State,
    pub motivo: String,
}

type Status = (State, &'static str);
type Targets = BTreeMap<Service, Target>;

struct Slot {
    port: Option<u16>,
    outside: bool,
    status: watch::Sender<Status>,
    generation: u64,
    task: Option<JoinHandle<()>>,
    child: Option<TunnelProcess>,
}

impl Slot {
    fn stop(&mut self) {
        self.generation += 1;
        if let Some(task) = self.task.take() {
            task.abort();
        }
        self.child = None;
    }

    fn set_status(&self, status: Status) -> bool {
        self.status.send_if_modified(|current| {
            if *current == status {
                return false;
            }
            *current = status;
            true
        })
    }
}

struct Inner {
    targets: Targets,
    slots: BTreeMap<Service, Slot>,
    file_error: Option<&'static str>,
    job: Option<Job>,
    closed: bool,
}

struct Shared {
    inner: Mutex<Inner>,
    runtime: Handle,
    ssh: Option<PathBuf>,
    simulated: bool,
    on_change: Arc<dyn Fn() + Send + Sync>,
    #[cfg(test)]
    test_args: Option<Vec<String>>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn configure(self: &Arc<Self>, inner: &mut Inner, service: Service) -> bool {
        let target = inner.targets.get(&service);
        let slot = inner.slots.get_mut(&service).unwrap();
        let status = match (target, slot.port) {
            _ if slot.outside => (State::Fora, ""),
            _ if inner.file_error.is_some() => (State::Falhou, inner.file_error.unwrap()),
            (None, _) => (State::Vazia, ""),
            _ if self.simulated => (State::Parada, "Conexão desativada no modo simulado."),
            (_, None) => (State::Falhou, "Não foi possível reservar uma porta local."),
            (Some(target), Some(port)) => {
                let shared = self.clone();
                let generation = slot.generation;
                let args = ssh_args(port, target);
                slot.task = Some(self.runtime.spawn(async move {
                    shared.run(service, generation, port, args).await;
                }));
                (State::Conectando, "")
            }
        };
        slot.set_status(status)
    }

    fn publish(&self, service: Service, generation: u64, status: Status, exited: bool) {
        let changed = {
            let mut inner = self.lock();
            let slot = inner.slots.get_mut(&service).unwrap();
            if slot.generation != generation {
                return;
            }
            if exited {
                slot.child = None;
            }
            slot.set_status(status)
        };
        if changed {
            (self.on_change)();
        }
    }

    async fn run(&self, service: Service, generation: u64, port: u16, args: Vec<String>) {
        let mut delay = 3;
        loop {
            let exit = {
                let mut inner = self.lock();
                if inner.slots[&service].generation != generation {
                    return;
                }
                if inner.job.is_none() {
                    inner.job = Job::new().ok();
                }
                self.spawn(inner.job.as_ref(), &args).map(|(child, exit)| {
                    inner.slots.get_mut(&service).unwrap().child = Some(child);
                    exit
                })
            };
            let reason = match exit {
                Ok(mut exit) => tokio::select! {
                    biased;
                    stderr = &mut exit => stderr.map_or(SSH_ERROR, |bytes| ssh_reason(&bytes)),
                    _ = self.monitor(service, generation, port, &mut delay) => unreachable!(),
                },
                Err(reason) => reason,
            };
            self.publish(service, generation, (State::Falhou, reason), true);
            sleep(Duration::from_secs(delay)).await;
            delay = (delay * 2).min(15);
        }
    }

    fn spawn(
        &self,
        job: Option<&Job>,
        args: &[String],
    ) -> std::result::Result<(TunnelProcess, JoinHandle<Vec<u8>>), &'static str> {
        let program = self
            .ssh
            .as_deref()
            .filter(|path| path.is_file())
            .ok_or(MISSING_SSH)?;
        #[cfg(test)]
        let args = self.test_args.as_deref().unwrap_or(args);
        job.ok_or(SSH_ERROR)?.spawn(program, args).map_err(|error| {
            if error.code == "not_found" {
                MISSING_SSH
            } else {
                SSH_ERROR
            }
        })
    }

    async fn monitor(&self, service: Service, generation: u64, port: u16, delay: &mut u64) {
        let mut interval = Duration::from_millis(100);
        loop {
            if let Some(status) = probe(port, Duration::from_millis(1500)).await {
                *delay = 3;
                interval = Duration::from_secs(if status.0 == State::Ligada { 15 } else { 5 });
                self.publish(service, generation, status, false);
            }
            sleep(interval).await;
        }
    }
}

pub struct Tunnels {
    file: PathBuf,
    shared: Arc<Shared>,
}

impl Tunnels {
    pub fn open(
        file: PathBuf,
        on_change: Arc<dyn Fn() + Send + Sync>,
        outside: &[Service],
        simulated: bool,
    ) -> Self {
        Self::open_with(
            file,
            on_change,
            outside,
            simulated,
            ssh_path(),
            #[cfg(test)]
            None,
        )
    }

    fn open_with(
        file: PathBuf,
        on_change: Arc<dyn Fn() + Send + Sync>,
        outside: &[Service],
        simulated: bool,
        ssh: Option<PathBuf>,
        #[cfg(test)] test_args: Option<Vec<String>>,
    ) -> Self {
        let (targets, file_error) = match read_targets(&file) {
            Ok(targets) => (targets, None),
            Err(reason) => (Targets::new(), Some(reason)),
        };
        // Hold all listeners together so no two services receive the same port.
        let listeners = SERVICES.map(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).ok());
        let slots = SERVICES
            .into_iter()
            .zip(&listeners)
            .map(|(service, listener)| {
                let port = listener
                    .as_ref()
                    .and_then(|listener| listener.local_addr().ok())
                    .map(|address| address.port());
                (
                    service,
                    Slot {
                        port,
                        outside: outside.contains(&service),
                        status: watch::channel((State::Vazia, "")).0,
                        generation: 0,
                        task: None,
                        child: None,
                    },
                )
            })
            .collect();
        drop(listeners);
        let shared = Arc::new(Shared {
            inner: Mutex::new(Inner {
                targets,
                slots,
                file_error,
                job: None,
                closed: false,
            }),
            runtime: Handle::current(),
            ssh,
            simulated,
            on_change,
            #[cfg(test)]
            test_args,
        });
        {
            let mut inner = shared.lock();
            for service in SERVICES {
                shared.configure(&mut inner, service);
            }
        }
        Self { file, shared }
    }

    pub fn list(&self) -> Vec<Connection> {
        let inner = self.shared.lock();
        SERVICES
            .into_iter()
            .map(|id| {
                let slot = &inner.slots[&id];
                let target = inner.targets.get(&id).filter(|_| !slot.outside);
                let (estado, motivo) = *slot.status.borrow();
                Connection {
                    id,
                    maquina: target
                        .map(|target| target.maquina.clone())
                        .unwrap_or_default(),
                    porta: target.map(|target| target.porta),
                    estado,
                    motivo: motivo.into(),
                }
            })
            .collect()
    }

    pub fn target(&self, service: Service) -> Option<Target> {
        self.shared.lock().targets.get(&service).cloned()
    }

    pub fn url(&self, service: Service) -> Option<String> {
        let inner = self.shared.lock();
        let slot = &inner.slots[&service];
        if self.shared.simulated
            || inner.closed
            || slot.outside
            || !inner.targets.contains_key(&service)
        {
            return None;
        }
        slot.port.map(|port| format!("http://127.0.0.1:{port}"))
    }

    pub fn save(&self, service: Service, target: Option<Target>) -> Result<()> {
        let target = target.map(|target| target.validate(service)).transpose()?;
        let changed = {
            let mut inner = self.shared.lock();
            if inner.closed {
                return Err(Error::new(
                    "unavailable",
                    "As conexões já foram encerradas.",
                ));
            }
            let mut targets = inner.targets.clone();
            if let Some(mut target) = target {
                if let Some(previous) = targets.get(&service) {
                    target.modelo = target.modelo.or_else(|| previous.modelo.clone());
                    target.esforco = target.esforco.or_else(|| previous.esforco.clone());
                }
                targets.insert(service, target);
            } else {
                targets.remove(&service);
            }
            write_targets(&self.file, &targets, inner.file_error.is_some())?;
            let repaired = inner.file_error.take().is_some();
            inner.targets = targets;
            inner.slots.get_mut(&service).unwrap().stop();
            let mut changed = self.shared.configure(&mut inner, service);
            if repaired {
                for other in SERVICES.into_iter().filter(|other| *other != service) {
                    changed |= self.shared.configure(&mut inner, other);
                }
            }
            changed
        };
        if changed {
            (self.shared.on_change)();
        }
        Ok(())
    }

    pub async fn ready(&self, service: Service, limit: Duration) {
        let mut status = self.shared.lock().slots[&service].status.subscribe();
        let _ = timeout(
            limit,
            status.wait_for(|(state, _)| *state != State::Conectando),
        )
        .await;
    }

    pub fn close(&self) {
        let mut inner = self.shared.lock();
        inner.closed = true;
        inner.job = None;
        for slot in inner.slots.values_mut() {
            slot.stop();
        }
    }
}

impl Drop for Tunnels {
    fn drop(&mut self) {
        self.close();
    }
}

fn read_targets(file: &Path) -> std::result::Result<Targets, &'static str> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Targets::new()),
        Err(_) => return Err("Não foi possível ler o arquivo de conexões."),
    };
    let invalid = "O arquivo de conexões tem dados inválidos.";
    let targets: Targets = serde_json::from_slice(&bytes).map_err(|_| invalid)?;
    targets
        .into_iter()
        .map(|(id, target)| {
            target
                .validate(id)
                .map(|target| (id, target))
                .map_err(|_| invalid)
        })
        .collect()
}

fn write_targets(file: &Path, targets: &Targets, backup: bool) -> Result<()> {
    let parent = file
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let unsaved = |_| Error::new("io", "Não foi possível guardar as conexões.");
    fs::create_dir_all(parent).map_err(unsaved)?;
    let bytes = serde_json::to_vec_pretty(targets)
        .map_err(|_| Error::new("io", "Não foi possível preparar as conexões."))?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(unsaved)?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(unsaved)?;
    let copy = if backup {
        let preserve = |_| {
            Error::new(
                "io",
                "Não foi possível fazer uma cópia do arquivo de conexões.",
            )
        };
        let mut copy = tempfile::Builder::new()
            .prefix("connections.json.invalido-")
            .tempfile_in(parent)
            .map_err(preserve)?;
        io::copy(&mut fs::File::open(file).map_err(preserve)?, &mut copy).map_err(preserve)?;
        copy.as_file().sync_all().map_err(preserve)?;
        Some(copy.keep().map_err(|error| preserve(error.error))?.1)
    } else {
        None
    };
    if let Err(error) = temp.persist(file) {
        if let Some(copy) = copy {
            let _ = fs::remove_file(copy);
        }
        return Err(unsaved(error.error));
    }
    Ok(())
}

fn ssh_path() -> Option<PathBuf> {
    let root = PathBuf::from(std::env::var_os("SystemRoot")?);
    root.is_absolute()
        .then(|| root.join("System32").join("OpenSSH").join("ssh.exe"))
}

fn ssh_args(local: u16, target: &Target) -> Vec<String> {
    [
        "-N",
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        "-L",
    ]
    .into_iter()
    .map(str::to_owned)
    .chain([
        format!("127.0.0.1:{local}:127.0.0.1:{}", target.porta),
        "--".into(),
        target.maquina.clone(),
    ])
    .collect()
}

fn ssh_reason(stderr: &[u8]) -> &'static str {
    let text = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if text.contains("remote host identification has changed") {
        "Aviso de segurança: a identidade da máquina mudou. Não conecte antes de confirmar a mudança."
    } else if text.contains("host key verification failed") {
        "Máquina desconhecida. Conecte uma vez pelo terminal para confirmar a identidade."
    } else if text.contains("permission denied") {
        "A máquina recusou sua chave SSH."
    } else if text.contains("could not resolve") {
        "O nome da máquina não foi encontrado."
    } else if ["timed out", "refused", "no route", "unreachable"]
        .iter()
        .any(|reason| text.contains(reason))
    {
        "A máquina não respondeu à conexão SSH."
    } else {
        SSH_ERROR
    }
}

async fn probe(port: u16, limit: Duration) -> Option<Status> {
    let mut stream = timeout(limit, TcpStream::connect((Ipv4Addr::LOCALHOST, port)))
        .await
        .ok()?
        .ok()?;
    match timeout(limit, stream.read(&mut [0])).await {
        Ok(Ok(0)) => Some((State::Parada, STOPPED)),
        Err(_) | Ok(Ok(_)) => Some((State::Ligada, "")),
        Ok(Err(error)) if error.kind() == io::ErrorKind::ConnectionReset => {
            Some((State::Parada, STOPPED))
        }
        Ok(Err(_)) => None,
    }
}

#[cfg(not(windows))]
struct Job;

#[cfg(not(windows))]
struct TunnelProcess {
    #[cfg(test)]
    abort: tokio::task::AbortHandle,
}

#[cfg(not(windows))]
impl Job {
    fn new() -> Result<Self> {
        Ok(Self)
    }

    #[cfg(not(test))]
    fn spawn(&self, _: &Path, _: &[String]) -> Result<(TunnelProcess, JoinHandle<Vec<u8>>)> {
        Err(Error::new("not_found", MISSING_SSH))
    }

    #[cfg(test)]
    fn spawn(
        &self,
        program: &Path,
        args: &[String],
    ) -> Result<(TunnelProcess, JoinHandle<Vec<u8>>)> {
        use std::process::Stdio;
        let mut child = tokio::process::Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let stderr = child.stderr.take().unwrap();
        let exit = tokio::spawn(async move {
            let mut bytes = Vec::new();
            let _ = stderr.take(64 * 1024).read_to_end(&mut bytes).await;
            let _ = child.wait().await;
            bytes
        });
        Ok((
            TunnelProcess {
                abort: exit.abort_handle(),
            },
            exit,
        ))
    }
}

#[cfg(all(not(windows), test))]
impl Drop for TunnelProcess {
    fn drop(&mut self) {
        self.abort.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn target() -> Target {
        Target {
            maquina: "usuario@servidor".into(),
            porta: 8000,
            modelo: None,
            esforco: None,
        }
    }

    fn quiet() -> Arc<dyn Fn() + Send + Sync> {
        Arc::new(|| {})
    }

    #[test]
    fn validates_machine_and_port() {
        for machine in ["usuario@servidor", "servidor", "usuario_1@1-servidor.local"] {
            let mut item = target();
            item.maquina = machine.into();
            item.porta = u16::MAX;
            assert!(item.validate(Service::Ia).is_ok());
        }
        for machine in [
            "",
            "@servidor",
            "usuario@",
            "usuario@@servidor",
            "-servidor",
            "usuario@-servidor",
            "servidor outro",
            "máquina",
            "servidor:22",
            "_servidor",
            &"a".repeat(256),
        ] {
            let mut item = target();
            item.maquina = machine.into();
            assert_eq!(
                item.validate(Service::Ia).unwrap_err().code,
                "invalid_arguments"
            );
        }
        let mut item = target();
        item.porta = 0;
        assert!(item.validate(Service::Ia).is_err());
    }

    #[tokio::test]
    async fn lists_saves_reopens_and_removes_targets() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("connections.json");
        let external = [Service::Dados];
        let tunnels = Tunnels::open(file.clone(), quiet(), &external, true);
        assert_eq!(
            tunnels.list().iter().map(|row| row.id).collect::<Vec<_>>(),
            SERVICES
        );
        let mut model = target();
        model.modelo = Some("modelo de teste".into());
        model.esforco = Some("low".into());
        tunnels.save(Service::Ia, Some(model.clone())).unwrap();
        tunnels.save(Service::Dados, Some(model.clone())).unwrap();
        tunnels.save(Service::Ia, Some(target())).unwrap();
        assert!(tunnels.url(Service::Ia).is_none());
        let list = tunnels.list();
        assert_eq!(list[0].maquina, "usuario@servidor");
        assert_eq!(list[0].porta, Some(8000));
        assert_eq!(list[1].estado, State::Fora);
        assert!(list[1].maquina.is_empty() && list[1].motivo.is_empty());
        assert_eq!(list[1].porta, None);
        assert_eq!(list[2].estado, State::Vazia);
        assert!(tunnels.target(Service::Dados).unwrap().modelo.is_none());
        drop(tunnels);

        let tunnels = Tunnels::open(file.clone(), quiet(), &[], true);
        assert_eq!(tunnels.target(Service::Ia), Some(model));
        assert_eq!(tunnels.target(Service::Dados), Some(target()));
        tunnels.save(Service::Ia, None).unwrap();
        assert_eq!(tunnels.list()[0].estado, State::Vazia);
        assert_eq!(
            read_targets(&file).unwrap(),
            Targets::from([(Service::Dados, target())])
        );
    }

    #[tokio::test]
    async fn preserves_broken_config_and_leaves_running_config_on_write_error() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("connections.json");
        let invalid = br#"{"ia":{"maquina":"usuario@servidor","porta":0}}"#;
        fs::write(&file, invalid).unwrap();
        let tunnels = Tunnels::open(file.clone(), quiet(), &[], true);
        assert!(tunnels
            .list()
            .iter()
            .all(|row| row.estado == State::Falhou && !row.motivo.is_empty()));
        assert_eq!(fs::read(&file).unwrap(), invalid);
        tunnels.save(Service::Ia, Some(target())).unwrap();
        for row in &tunnels.list()[1..] {
            assert_eq!(row.estado, State::Vazia);
        }
        let saved = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| path != &file)
            .unwrap();
        assert_eq!(fs::read(saved).unwrap(), invalid);

        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert!(tunnels.save(Service::Ia, None).is_err());
        assert_eq!(tunnels.target(Service::Ia), Some(target()));
        assert_eq!(tunnels.list()[0].estado, State::Parada);
    }

    #[test]
    fn classifies_ssh_failures_without_including_stderr() {
        let cases = [
            ("Permission denied (publickey)", "recusou sua chave"),
            ("Host key verification failed", "uma vez pelo terminal"),
            (
                "REMOTE HOST IDENTIFICATION HAS CHANGED\nHost key verification failed",
                "Aviso de segurança",
            ),
            ("Could not resolve", "nome da máquina"),
            ("Connection timed out", "não respondeu"),
            ("Connection refused", "não respondeu"),
            ("No route to host", "não respondeu"),
            ("Network is unreachable", "não respondeu"),
        ];
        for (stderr, expected) in cases {
            let reason = ssh_reason(stderr.as_bytes());
            assert!(reason.contains(expected), "{reason}");
            assert!(!reason.contains(stderr));
        }
        assert_eq!(ssh_reason(b"unrecognized failure"), SSH_ERROR);
    }

    #[tokio::test]
    async fn probes_listeners_that_stay_open_and_close() {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let limit = Duration::from_millis(50);
        let (held, (connection, _)) = tokio::join!(probe(port, limit), async {
            listener.accept().await.unwrap()
        });
        assert_eq!(held, Some((State::Ligada, "")));
        drop(connection);
        let (closed, ()) = tokio::join!(probe(port, limit), async {
            drop(listener.accept().await.unwrap())
        });
        assert_eq!(closed, Some((State::Parada, STOPPED)));
    }

    #[tokio::test]
    async fn reports_a_fake_ssh_failure_and_preserves_the_local_port() {
        #[cfg(windows)]
        let (program, args) = (
            PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                .join("System32/WindowsPowerShell/v1.0/powershell.exe"),
            [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::Error.WriteLine('Permission denied'); exit 1",
            ],
        );
        #[cfg(not(windows))]
        let (program, args) = (
            PathBuf::from("/bin/sh"),
            ["-c", "echo Permission denied >&2; exit 1"],
        );
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("connections.json");
        let changes = Arc::new(AtomicUsize::new(0));
        let notified = changes.clone();
        let tunnels = Tunnels::open_with(
            file,
            Arc::new(move || {
                notified.fetch_add(1, Ordering::SeqCst);
            }),
            &[],
            false,
            Some(program),
            Some(args.into_iter().map(str::to_owned).collect()),
        );
        tunnels.save(Service::Ia, Some(target())).unwrap();
        let url = tunnels.url(Service::Ia).unwrap();
        tunnels.ready(Service::Ia, Duration::from_secs(20)).await;
        assert_eq!(tunnels.list()[0].estado, State::Falhou);
        assert_eq!(tunnels.list()[0].motivo, "A máquina recusou sua chave SSH.");

        let mut replacement = target();
        replacement.maquina = "servidor".into();
        replacement.porta += 1;
        tunnels.save(Service::Ia, Some(replacement)).unwrap();
        assert_eq!(tunnels.url(Service::Ia).as_deref(), Some(url.as_str()));
        tunnels.ready(Service::Ia, Duration::from_secs(20)).await;
        assert_eq!(tunnels.list()[0].estado, State::Falhou);
        assert_eq!(changes.load(Ordering::SeqCst), 4);
    }
}
