//! Looks for a newer signed app, downloads it and swaps the executable. Nothing happens without the user's click.
//! The page only says "look", "download" and "restart": addresses and the public key come from `tauri.conf.json`.

use crate::{lock, App, Failure, Reply};
use local_agent::{tunnels::Tunnels, Error};
use serde::Serialize;
use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Updates {
    found: Option<Update>,
    ready: Option<Vec<u8>>,
}

#[derive(Serialize)]
pub struct Available {
    version: String,
    current: String,
    notes: Vec<String>,
}

fn failure(message: &str) -> Failure {
    Error::new("update", message).into()
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// A copy of the app without an update address or key, such as a fork, never looks for updates.
#[tauri::command]
pub async fn check_update(app: AppHandle, state: State<'_, App>) -> Reply<Option<Available>> {
    if let Ok(current) = std::env::current_exe() {
        // The new version opened, so the one it replaced is no longer needed.
        let _ = fs::remove_file(beside(&current, ".anterior"));
    }
    let has_key = app.config().plugins.0.get("updater").is_some_and(|updater| {
        updater["pubkey"].as_str().is_some_and(|key| !key.is_empty())
    });
    if crate::simulated() || !has_key {
        return Ok(None);
    }
    let Ok(updater) = app
        .updater_builder()
        .timeout(Duration::from_secs(300))
        .build()
    else {
        return Ok(None);
    };
    let found = updater
        .check()
        .await
        .map_err(|_| failure("Não foi possível procurar uma versão nova"))?;
    let available = found.as_ref().map(|update| Available {
        version: update.version.clone(),
        current: update.current_version.clone(),
        notes: notes(update.body.as_deref().unwrap_or_default()),
    });
    let mut updates = lock(&state.updates);
    let same = updates.found.as_ref().map(|update| &update.version)
        == found.as_ref().map(|update| &update.version);
    if !same {
        updates.ready = None;
    }
    updates.found = found;
    Ok(available)
}

fn notes(body: &str) -> Vec<String> {
    body.lines()
        .map(|line| line.trim().trim_start_matches("- ").trim())
        .filter(|line| !line.is_empty())
        .take(6)
        .map(|line| line.chars().take(160).collect())
        .collect()
}

#[tauri::command]
pub async fn download_update(app: AppHandle, state: State<'_, App>) -> Reply<()> {
    let update = {
        let updates = lock(&state.updates);
        if updates.ready.is_some() {
            return Ok(());
        }
        updates.found.clone().ok_or_else(crate::missing)?
    };
    let (mut done, mut shown) = (0u64, 0u64);
    // `download` only returns the file after checking its signature against the public key.
    let bytes = update
        .download(
            |size, total| {
                done += size as u64;
                let percent = total.map_or(0, |total| (done * 100 / total.max(1)).min(100));
                if percent != shown {
                    shown = percent;
                    let _ = app.emit_to("main", "update-progress", percent);
                }
            },
            || (),
        )
        .await
        .map_err(|error| match error {
            tauri_plugin_updater::Error::Reqwest(_) | tauri_plugin_updater::Error::Network(_) => {
                failure("O download parou. Confira a internet e tente de novo.")
            }
            _ => failure("O arquivo baixado não passou na conferência e foi descartado."),
        })?;
    if !bytes.starts_with(b"MZ") {
        return Err(failure(
            "O arquivo baixado não passou na conferência e foi descartado.",
        ));
    }
    lock(&state.updates).ready = Some(bytes);
    Ok(())
}

#[tauri::command]
pub fn apply_update(
    app: AppHandle,
    state: State<'_, App>,
    tunnels: State<'_, Tunnels>,
) -> Reply<()> {
    let mut updates = lock(&state.updates);
    let bytes = updates.ready.as_deref().ok_or_else(crate::missing)?;
    let current = std::env::current_exe().map_err(Error::from)?;
    replace(&current, bytes, |app| Command::new(app).spawn().map(|_| ())).map_err(|_| {
        failure("Não foi possível trocar o aplicativo. A versão atual continua aqui.")
    })?;
    updates.ready = None;
    drop(updates);
    tunnels.close();
    state.close_all();
    app.exit(0);
    Ok(())
}

fn beside(app: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(app);
    name.push(suffix);
    name.into()
}

/// Windows lets a running program be renamed but not overwritten. Any failure puts the current one back.
fn replace(
    app: &Path,
    bytes: &[u8],
    open: impl FnOnce(&Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let (new, old) = (beside(app, ".novo"), beside(app, ".anterior"));
    if let Err(error) = fs::write(&new, bytes) {
        let _ = fs::remove_file(&new);
        return Err(error);
    }
    let swapped = fs::rename(app, &old).and_then(|()| fs::rename(&new, app));
    swapped.and_then(|()| open(app)).inspect_err(|_| {
        if old.exists() {
            let _ = fs::rename(&old, app);
        }
        let _ = fs::remove_file(&new);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("ai-lab-update-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let app = folder.join("AI Lab.exe");
        fs::write(&app, "versão antiga").unwrap();
        app
    }

    fn files(app: &Path) -> usize {
        fs::read_dir(app.parent().unwrap()).unwrap().count()
    }

    #[test]
    fn swaps_the_app_and_keeps_the_previous_one_until_the_new_one_opens() {
        let app = installed("troca");
        fs::write(beside(&app, ".anterior"), "mais antiga ainda").unwrap();
        replace(&app, b"nova", |app| {
            assert_eq!(fs::read(app)?, b"nova");
            Ok(())
        })
        .unwrap();
        assert_eq!(
            fs::read_to_string(beside(&app, ".anterior")).unwrap(),
            "versão antiga"
        );
        assert_eq!(files(&app), 2);
        fs::remove_dir_all(app.parent().unwrap()).unwrap();
    }

    #[test]
    fn puts_the_current_app_back_when_the_new_one_does_not_open() {
        let app = installed("volta");
        replace(&app, b"nova", |_| Err(std::io::Error::other("não abriu"))).unwrap_err();
        assert_eq!(fs::read_to_string(&app).unwrap(), "versão antiga");
        assert_eq!(files(&app), 1);
        fs::remove_dir_all(app.parent().unwrap()).unwrap();
    }

    #[test]
    fn release_notes_become_short_lines() {
        assert_eq!(
            notes("- Uma coisa\n\n- Outra coisa\r\n"),
            ["Uma coisa", "Outra coisa"]
        );
        assert_eq!(notes(&"- a\n".repeat(20)).len(), 6);
    }
}
