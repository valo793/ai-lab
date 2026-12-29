use std::io;
use std::net::TcpListener;
use std::process::ExitCode;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use conversas::{Config, ServeError};

fn install_shutdown(stop: Arc<AtomicBool>) -> io::Result<()> {
    #[cfg(unix)]
    {
        use signal_hook::consts::{SIGINT, SIGTERM};
        signal_hook::flag::register(SIGTERM, Arc::clone(&stop))?;
        signal_hook::flag::register(SIGINT, stop)?;
    }
    #[cfg(not(unix))]
    let _ = stop;
    Ok(())
}

fn run() -> Result<(), &'static str> {
    let config = Config::from_env();
    let stop = Arc::new(AtomicBool::new(false));
    install_shutdown(Arc::clone(&stop)).map_err(|_| "Falha ao configurar o encerramento.")?;
    let listener =
        TcpListener::bind(&config.endereco).map_err(|_| "Falha ao abrir o endereço HTTP.")?;
    conversas::serve(listener, &config.banco, &stop).map_err(|error| match error {
        ServeError::Database(_) => "Falha no SQLite. Verifique o banco e a versão do esquema.",
        ServeError::Listener(_) => "Falha no servidor HTTP.",
        ServeError::WorkerPanicked => "Falha em uma thread de atendimento.",
    })
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
