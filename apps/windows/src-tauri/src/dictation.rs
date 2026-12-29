//! Turns speech into text on this computer. The engine and the model are downloaded once, after the user's click,
//! and must match the hashes below. The recording goes from the page to the engine in memory: it is never written to disk.

use crate::{App, Failure, Reply};
use local_agent::Error;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tauri::{ipc::InvokeBody, AppHandle, Emitter, Manager, State};

const RATE: usize = 16_000;
/// The page stops at five minutes. The slack covers the time it takes to stop.
const MAX_SECONDS: usize = 310;

struct Download {
    url: &'static str,
    sha256: &'static str,
    size: u64,
}

const ENGINE: Download = Download {
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
    sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
    size: 9_168_428,
};
const MODEL: Download = Download {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin",
    sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    size: 190_085_487,
};

#[derive(Default)]
pub struct Dictation {
    /// One installation at a time. Whoever arrives later waits and finds it ready.
    installing: tauri::async_runtime::Mutex<()>,
}

#[derive(Serialize)]
pub struct Status {
    ready: bool,
    megabytes: u64,
}

fn failure(message: &str) -> Failure {
    Error::new("dictation", message).into()
}

fn broken<E>(_: E) -> Failure {
    failure("Não foi possível guardar os arquivos do ditado. Confira o espaço em disco e tente de novo.")
}

fn folder(app: &AppHandle) -> Reply<PathBuf> {
    // Debug builds only: automated tests install in a throwaway folder.
    if cfg!(debug_assertions) {
        if let Some(folder) = std::env::var_os("AI_LAB_DITADO_TESTE") {
            return Ok(folder.into());
        }
    }
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|_| failure("Pasta do aplicativo indisponível"))?;
    Ok(data.join("ditado"))
}

fn engine(folder: &Path) -> PathBuf {
    folder.join("motor").join("whisper-cli.exe")
}

fn model(folder: &Path) -> PathBuf {
    folder.join("modelo.bin")
}

fn has_model(folder: &Path) -> bool {
    fs::metadata(model(folder)).is_ok_and(|file| file.len() == MODEL.size)
}

#[tauri::command]
pub fn dictation_status(app: AppHandle) -> Reply<Status> {
    let folder = folder(&app)?;
    Ok(Status {
        ready: engine(&folder).is_file() && has_model(&folder),
        megabytes: (ENGINE.size + MODEL.size) / 1_000_000,
    })
}

#[tauri::command]
pub async fn prepare_dictation(app: AppHandle, state: State<'_, App>) -> Reply<()> {
    let _one = state.dictation.installing.lock().await;
    let folder = folder(&app)?;
    fs::create_dir_all(&folder).map_err(broken)?;
    let total = ENGINE.size + MODEL.size;
    let mut shown = 0;
    let mut progress = |done: u64| {
        let percent = (done * 100 / total).min(100);
        if percent != shown {
            shown = percent;
            let _ = app.emit_to("main", "dictation-progress", percent);
        }
    };
    if !engine(&folder).is_file() {
        let zip = folder.join("motor.zip");
        fetch(&ENGINE, &zip, &mut progress).await?;
        let unpacked = unpack(&zip, &folder);
        let _ = fs::remove_file(&zip);
        unpacked.map_err(broken)?;
    }
    if !has_model(&folder) {
        fetch(&MODEL, &model(&folder), |done| progress(ENGINE.size + done)).await?;
    }
    Ok(())
}

/// Leaves `target` in place only when the size and the hash match.
async fn fetch(from: &Download, target: &Path, mut progress: impl FnMut(u64)) -> Reply<()> {
    let part = target.with_extension("parte");
    let result = async {
        let offline = |_| failure("O download parou. Confira a internet e tente de novo.");
        let mut reply = reqwest::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(20))
            .read_timeout(Duration::from_secs(30))
            .build()
            .and_then(|client| {
                client
                    .get(from.url)
                    .build()
                    .map(|request| (client, request))
            })
            .map(|(client, request)| client.execute(request))
            .map_err(offline)?
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(offline)?;
        let mut file = File::create(&part).map_err(broken)?;
        let (mut hash, mut done) = (Sha256::new(), 0);
        while let Some(chunk) = reply.chunk().await.map_err(offline)? {
            done += chunk.len() as u64;
            if done > from.size {
                break;
            }
            hash.update(&chunk);
            file.write_all(&chunk).map_err(broken)?;
            progress(done);
        }
        file.sync_all().map_err(broken)?;
        drop(file);
        if done != from.size || format!("{:x}", hash.finalize()) != from.sha256 {
            return Err(failure(
                "O arquivo baixado não passou na conferência e foi descartado. Tente de novo.",
            ));
        }
        fs::rename(&part, target).map_err(broken)
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    result
}

/// Windows ships `tar`, which reads zip files. Only the parts that dictation uses are kept.
fn unpack(zip: &Path, folder: &Path) -> std::io::Result<()> {
    let (new, ready) = (folder.join("motor.novo"), folder.join("motor"));
    let _ = fs::remove_dir_all(&new);
    fs::create_dir_all(&new)?;
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let status = quiet(&PathBuf::from(root).join("System32").join("tar.exe"))
        .arg("-xf")
        .arg(zip)
        .arg("-C")
        .arg(&new)
        .args(["--strip-components", "1"])
        .args([
            "Release/whisper-cli.exe",
            "Release/whisper.dll",
            "Release/ggml*.dll",
        ])
        .stdin(Stdio::null())
        .status()?;
    if !status.success() || !new.join("whisper-cli.exe").is_file() {
        let _ = fs::remove_dir_all(&new);
        return Err(std::io::Error::other("motor incompleto"));
    }
    let _ = fs::remove_dir_all(&ready);
    fs::rename(&new, &ready)
}

/// The app has no console, so without this flag a black window would flash.
fn quiet(program: &Path) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Receives mono 16-bit samples at 16 kHz. An empty answer means that nobody spoke.
#[tauri::command]
pub async fn transcribe(app: AppHandle, request: tauri::ipc::Request<'_>) -> Reply<String> {
    let InvokeBody::Raw(samples) = request.body() else {
        return Err(failure("Gravação inválida"));
    };
    if samples.len() % 2 != 0 || samples.len() > MAX_SECONDS * RATE * 2 {
        return Err(failure("Gravação longa demais. Dite em partes menores."));
    }
    if !has_speech(samples) {
        return Ok(String::new());
    }
    let (sound, folder) = (wave(samples), folder(&app)?);
    tauri::async_runtime::spawn_blocking(move || run(&folder, sound))
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| failure("Não foi possível transcrever. Tente falar de novo."))
}

/// The model invents words when it hears silence, so at least 150 ms must be louder than a quiet room.
fn has_speech(samples: &[u8]) -> bool {
    const WINDOW: usize = RATE * 30 / 1000 * 2;
    const QUIET: f64 = 130.0;
    let loud = samples.chunks_exact(WINDOW).filter(|window| {
        let power: f64 = window
            .chunks_exact(2)
            .map(|pair| f64::from(i16::from_le_bytes([pair[0], pair[1]])).powi(2))
            .sum();
        (power / (WINDOW / 2) as f64).sqrt() > QUIET
    });
    loud.count() >= 5
}

fn wave(samples: &[u8]) -> Vec<u8> {
    let (size, rate) = (samples.len() as u32, RATE as u32);
    let mut file = Vec::with_capacity(44 + samples.len());
    file.extend(b"RIFF");
    file.extend((36 + size).to_le_bytes());
    file.extend(b"WAVEfmt ");
    file.extend(16u32.to_le_bytes());
    file.extend([1u16, 1].map(u16::to_le_bytes).concat());
    file.extend(rate.to_le_bytes());
    file.extend((rate * 2).to_le_bytes());
    file.extend([2u16, 16].map(u16::to_le_bytes).concat());
    file.extend(b"data");
    file.extend(size.to_le_bytes());
    file.extend(samples);
    file
}

fn run(folder: &Path, sound: Vec<u8>) -> std::io::Result<String> {
    // Half of the logical processors is about one thread per core; more than that only makes the computer slower.
    let threads = std::thread::available_parallelism().map_or(4, |all| (all.get() / 2).clamp(1, 8));
    let mut engine = quiet(&engine(folder))
        .arg("-m")
        .arg(model(folder))
        .args(["-l", "pt", "-t", &threads.to_string()])
        // Text only, from standard input to standard output.
        .args(["-nt", "-np", "-sns", "-otxt", "-f", "-"])
        .current_dir(folder)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let (mut input, mut output) = (engine.stdin.take(), engine.stdout.take());
    let writer = std::thread::spawn(move || input.as_mut().map(|input| input.write_all(&sound)));
    let reader = std::thread::spawn(move || {
        let mut text = vec![];
        output.as_mut().map(|output| output.read_to_end(&mut text));
        text
    });
    let deadline = Instant::now() + Duration::from_secs(180);
    let status = loop {
        match engine.try_wait()? {
            Some(status) => break status,
            None if Instant::now() > deadline => {
                let _ = engine.kill();
                break engine.wait()?;
            }
            None => std::thread::sleep(Duration::from_millis(30)),
        }
    };
    let _ = writer.join();
    let text = reader.join().unwrap_or_default();
    if !status.success() {
        return Err(std::io::Error::other("o motor falhou"));
    }
    Ok(clean(&String::from_utf8_lossy(&text)))
}

/// One line, without notes such as `[Música]` when they are all the model heard.
fn clean(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let only_note = [('[', ']'), ('(', ')'), ('*', '*')]
        .iter()
        .any(|(open, close)| line.starts_with(*open) && line.ends_with(*close));
    if only_note {
        String::new()
    } else {
        line
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(volume: f64, seconds: f64) -> Vec<u8> {
        (0..(RATE as f64 * seconds) as usize)
            .flat_map(|at| (((at as f64 * 0.17).sin() * volume) as i16).to_le_bytes())
            .collect()
    }

    #[test]
    fn silence_noise_and_clicks_are_not_speech() {
        assert!(!has_speech(&[]));
        assert!(!has_speech(&tone(0.0, 3.0)));
        assert!(!has_speech(&tone(60.0, 3.0)));
        assert!(!has_speech(
            &[tone(20_000.0, 0.05), tone(0.0, 2.0)].concat()
        ));
        assert!(has_speech(&[tone(0.0, 1.0), tone(900.0, 0.4)].concat()));
    }

    #[test]
    fn the_recording_becomes_a_valid_wave_file() {
        let file = wave(&[1, 0, 2, 0]);
        assert_eq!(file.len(), 48);
        assert_eq!(&file[..4], b"RIFF");
        assert_eq!(file[4..8], 40u32.to_le_bytes());
        assert_eq!(file[24..28], 16_000u32.to_le_bytes());
        assert_eq!(file[40..], [4, 0, 0, 0, 1, 0, 2, 0]);
    }

    #[test]
    fn the_text_comes_in_one_line_and_without_notes() {
        assert_eq!(
            clean("\r\n Abre o arquivo,\r\n por favor.\r\n"),
            "Abre o arquivo, por favor."
        );
        assert_eq!(clean(" [Música de fundo] "), "");
        assert_eq!(clean("Usa a lista (a nova)"), "Usa a lista (a nova)");
    }
}
