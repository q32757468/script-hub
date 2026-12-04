use crate::hub::Shared;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::Emitter;
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

const RELAUNCH_SHOW_MARKER: &str = ".relaunch-show";
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Default)]
pub struct UpdateState {
    pending: Mutex<Option<Update>>,
    cached_info: Mutex<Option<UpdateInfo>>,
    startup_checked: AtomicBool,
    busy: AtomicBool,
}

impl UpdateState {
    pub fn is_busy(&self) -> bool {
        self.busy.load(Ordering::SeqCst)
    }
}

struct BusyGuard<'a>(&'a AtomicBool);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub version: String,
    pub date: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub stage: String,
    pub downloaded: u64,
    pub total: Option<u64>,
}

pub fn consume_relaunch_marker(root: &Path) -> bool {
    let marker = relaunch_marker_path(root);
    if !marker.exists() {
        return false;
    }
    let _ = std::fs::remove_file(marker);
    true
}

fn relaunch_marker_path(root: &Path) -> PathBuf {
    root.join(RELAUNCH_SHOW_MARKER)
}

fn to_update_info(update: &Update) -> UpdateInfo {
    UpdateInfo {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        date: update
            .raw_json
            .get("pub_date")
            .and_then(|value| value.as_str())
            .map(ToString::to_string),
        notes: update.body.clone(),
    }
}

fn format_updater_error(error: UpdaterError) -> String {
    match error {
        UpdaterError::ReleaseNotFound => {
            "未找到可用的更新清单（请确认 GitHub Release 已上传 latest.json）".into()
        }
        UpdaterError::TargetNotFound(_) | UpdaterError::TargetsNotFound(_) => {
            "当前系统平台暂无可用的更新包".into()
        }
        UpdaterError::Minisign(_) | UpdaterError::Base64(_) | UpdaterError::SignatureUtf8(_) => {
            format!("更新包签名校验失败：{error}")
        }
        UpdaterError::Reqwest(err) => format!("连接更新服务器失败：{err}"),
        UpdaterError::Network(detail) => format!("下载更新失败：{detail}"),
        UpdaterError::InsecureTransportProtocol => "更新地址必须使用 HTTPS 协议".into(),
        other => format!("更新失败：{other}"),
    }
}

fn emit_progress(app: &tauri::AppHandle, stage: &str, downloaded: u64, total: Option<u64>) {
    let _ = app.emit(
        "update-progress",
        UpdateProgress {
            stage: stage.to_string(),
            downloaded,
            total,
        },
    );
}

#[tauri::command]
pub async fn check_update(
    app: tauri::AppHandle,
    update_state: tauri::State<'_, UpdateState>,
    automatic: Option<bool>,
) -> Result<Option<UpdateInfo>, String> {
    if automatic.unwrap_or(false) && update_state.startup_checked.load(Ordering::SeqCst) {
        return Ok(update_state.cached_info.lock().unwrap().clone());
    }
    if update_state.busy.load(Ordering::SeqCst) {
        return Err("正在下载或安装更新，请稍候".into());
    }
    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(format_updater_error)?;
    let found = updater.check().await.map_err(format_updater_error)?;
    let mut pending = update_state.pending.lock().unwrap();
    let mut cached = update_state.cached_info.lock().unwrap();
    update_state.startup_checked.store(true, Ordering::SeqCst);
    if let Some(update) = found {
        let info = to_update_info(&update);
        *pending = Some(update);
        *cached = Some(info.clone());
        Ok(Some(info))
    } else {
        *pending = None;
        *cached = None;
        Ok(None)
    }
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    shared: tauri::State<'_, Shared>,
    update_state: tauri::State<'_, UpdateState>,
) -> Result<(), String> {
    if update_state.busy.swap(true, Ordering::SeqCst) {
        return Err("正在下载或安装更新，请勿重复操作".into());
    }
    let _guard = BusyGuard(&update_state.busy);

    let pending_update = update_state.pending.lock().unwrap().take();
    let mut update = match pending_update {
        Some(update) => update,
        None => {
            let updater = app
                .updater_builder()
                .timeout(CHECK_TIMEOUT)
                .build()
                .map_err(format_updater_error)?;
            updater
                .check()
                .await
                .map_err(format_updater_error)?
                .ok_or_else(|| "当前已是最新版本".to_string())?
        }
    };
    update.timeout = Some(DOWNLOAD_TIMEOUT);

    let downloaded = Arc::new(AtomicU64::new(0));
    let total_size = Arc::new(Mutex::new(None::<u64>));
    let last_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));

    let downloaded_for_chunk = downloaded.clone();
    let total_for_chunk = total_size.clone();
    let last_emit_for_chunk = last_emit.clone();
    let app_for_chunk = app.clone();

    let downloaded_for_finish = downloaded.clone();
    let total_for_finish = total_size.clone();
    let app_for_finish = app.clone();

    let bytes = match update
        .download(
            move |chunk_length, content_length| {
                let next = downloaded_for_chunk.fetch_add(chunk_length as u64, Ordering::SeqCst)
                    + chunk_length as u64;
                if let Some(total) = content_length {
                    *total_for_chunk.lock().unwrap() = Some(total);
                }
                let mut last = last_emit_for_chunk.lock().unwrap();
                let finished_chunk = content_length.is_some_and(|total| next >= total);
                if finished_chunk || last.elapsed() >= Duration::from_millis(80) {
                    *last = Instant::now();
                    emit_progress(&app_for_chunk, "downloading", next, content_length);
                }
            },
            move || {
                let final_downloaded = downloaded_for_finish.load(Ordering::SeqCst);
                let final_total = *total_for_finish.lock().unwrap();
                emit_progress(&app_for_finish, "verifying", final_downloaded, final_total);
            },
        )
        .await
    {
        Ok(bytes) => bytes,
        Err(err) => {
            *update_state.pending.lock().unwrap() = Some(update);
            return Err(format_updater_error(err));
        }
    };

    let final_downloaded = downloaded.load(Ordering::SeqCst);
    let final_total = *total_size.lock().unwrap();
    emit_progress(&app, "stopping", final_downloaded, final_total);

    let shared_for_shutdown = shared.inner().clone();
    let shutdown_result =
        tauri::async_runtime::spawn_blocking(move || shared_for_shutdown.shutdown())
            .await
            .map_err(|e| e.to_string())?;
    if let Err(err) = shutdown_result {
        *update_state.pending.lock().unwrap() = Some(update);
        return Err(format!("停止运行中的任务失败，已取消安装更新：{err}"));
    }

    let root = shared.0.lock().unwrap().store.root.clone();
    let wrote_marker = if std::env::args_os()
        .skip(1)
        .any(|arg| arg == crate::AUTOSTART_ARG)
    {
        std::fs::write(relaunch_marker_path(&root), b"1").is_ok()
    } else {
        false
    };

    emit_progress(&app, "installing", final_downloaded, final_total);
    let install_result = tauri::async_runtime::spawn_blocking(move || update.install(&bytes))
        .await
        .map_err(|e| e.to_string())?;
    if let Err(err) = install_result {
        if wrote_marker {
            let _ = std::fs::remove_file(relaunch_marker_path(&root));
        }
        return Err(format_updater_error(err));
    }

    #[cfg(not(windows))]
    {
        app.restart();
    }

    #[cfg(windows)]
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn relaunch_marker_is_consumed_once() {
        let root =
            std::env::temp_dir().join(format!("script-hub-updater-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        assert!(!consume_relaunch_marker(&root));

        fs::write(relaunch_marker_path(&root), b"1").unwrap();
        assert!(consume_relaunch_marker(&root));
        assert!(!consume_relaunch_marker(&root));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn updater_errors_translate_to_clear_messages() {
        assert!(format_updater_error(UpdaterError::ReleaseNotFound).contains("latest.json"));
        assert!(
            format_updater_error(UpdaterError::TargetsNotFound(vec!["windows-x86_64".into()]))
                .contains("暂无可用的更新包")
        );
        assert!(format_updater_error(UpdaterError::InsecureTransportProtocol).contains("HTTPS"));
    }
}
