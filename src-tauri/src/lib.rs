mod hub;
mod lightweight;
mod model;
mod process;
mod storage;
mod updater;
#[cfg(windows)]
mod windows_process;

use hub::{Hub, Shared, Snapshot};
use model::{Config, Preview, Task};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{Emitter, Manager};
#[cfg(not(windows))]
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

type Result<T> = std::result::Result<T, String>;
const AUTOSTART_ARG: &str = "--autostart";
static EXIT_ALLOWED: AtomicBool = AtomicBool::new(false);
static EXIT_PENDING: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn snapshot(state: tauri::State<Shared>) -> Result<Snapshot> {
    state.0.lock().unwrap().snapshot()
}

fn app_label(base: &str, dev: bool) -> String {
    if dev {
        format!("{base} (Dev)")
    } else {
        base.to_string()
    }
}

fn configure_tauri_config(config: &mut tauri::Config, dev: bool) {
    if !dev {
        return;
    }
    for window in &mut config.app.windows {
        window.title = app_label(&window.title, true);
    }
}

fn apply_autostart(app: &tauri::AppHandle, enabled: bool) -> Result<()> {
    // Dev builds load from devUrl and use the console subsystem; never touch the
    // user's login startup entry so dev runs cannot overwrite an installed app.
    if tauri::is_dev() {
        return Ok(());
    }
    #[cfg(windows)]
    let manager = {
        let exe = std::env::current_exe().map_err(|e| format!("无法获取应用路径：{e}"))?;
        auto_launch::AutoLaunch::new(
            &app.package_info().name,
            &format!("\"{}\"", exe.display()),
            auto_launch::WindowsEnableMode::CurrentUser,
            &[AUTOSTART_ARG],
        )
    };
    #[cfg(not(windows))]
    let manager = app.autolaunch();
    if enabled {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|e| format!("应用开机启动设置失败：{e}"))
}

#[tauri::command]
fn save_config(
    app: tauri::AppHandle,
    state: tauri::State<Shared>,
    config: Config,
    overwrite: bool,
) -> Result<()> {
    let mut hub = state.0.lock().unwrap();
    let old = hub.config.settings.launch_at_login;
    let next = config.settings.launch_at_login;
    hub.save(config, overwrite)?;
    if (old != next || hub.app_error.is_some())
        && let Err(error) = apply_autostart(&app, next)
    {
        let mut rollback = hub.config.clone();
        rollback.settings.launch_at_login = old;
        hub.save(rollback, false)?;
        return Err(error);
    }
    hub.app_error = None;
    lightweight::sync_enabled(&app, hub.config.settings.lightweight_mode);
    Ok(())
}

#[tauri::command]
fn reload_config(app: tauri::AppHandle, state: tauri::State<Shared>) -> Result<()> {
    let mut hub = state.0.lock().unwrap();
    hub.reload()?;
    apply_autostart(&app, hub.config.settings.launch_at_login)?;
    hub.app_error = None;
    lightweight::sync_enabled(&app, hub.config.settings.lightweight_mode);
    Ok(())
}

#[tauri::command]
fn recover_config(app: tauri::AppHandle, state: tauri::State<Shared>, backup: bool) -> Result<()> {
    let mut hub = state.0.lock().unwrap();
    hub.recover(backup)?;
    apply_autostart(&app, hub.config.settings.launch_at_login)?;
    hub.app_error = None;
    lightweight::sync_enabled(&app, hub.config.settings.lightweight_mode);
    Ok(())
}

#[tauri::command]
fn preview_command(state: tauri::State<Shared>, task: Task) -> Result<Preview> {
    let hub = state.0.lock().unwrap();
    model::render(&task, &hub.store.root, false)
}

#[tauri::command]
async fn run_task(state: tauri::State<'_, Shared>, task_id: String, action: String) -> Result<()> {
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "start" => shared.start(&task_id),
        "stop" => shared.stop(&task_id),
        "restart" => shared.restart(&task_id),
        _ => Err("未知运行操作".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn choose_path(app: tauri::AppHandle, directory: bool) -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file();
        let file = if directory {
            dialog.blocking_pick_folder()
        } else {
            dialog.blocking_pick_file()
        };
        file.map(|p| {
            p.into_path()
                .map(|p| p.to_string_lossy().to_string())
                .map_err(|e| e.to_string())
        })
        .transpose()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_file(
    state: tauri::State<'_, Shared>,
    source: String,
    overwrite: Option<bool>,
) -> Result<()> {
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        shared
            .0
            .lock()
            .unwrap()
            .import(PathBuf::from(source), overwrite.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn delete_file(state: tauri::State<Shared>, file_id: String) -> Result<()> {
    state.0.lock().unwrap().delete_file(&file_id)
}

#[tauri::command]
fn open_directory(
    app: tauri::AppHandle,
    state: tauri::State<Shared>,
    target: Option<String>,
) -> Result<()> {
    let path = {
        let hub = state.0.lock().unwrap();
        match target.as_deref() {
            Some("files") => hub.store.root.join("files"),
            _ => hub.store.root.clone(),
        }
    };
    if target.as_deref() == Some("files") {
        std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn read_output(state: tauri::State<Shared>, run_id: String) -> Result<String> {
    state.0.lock().unwrap().output(&run_id)
}
#[tauri::command]
fn clear_output(state: tauri::State<Shared>, run_id: String) -> Result<()> {
    state.0.lock().unwrap().clear_output(&run_id)
}
#[tauri::command]
fn clear_history(state: tauri::State<Shared>, task_id: String) -> Result<()> {
    state.0.lock().unwrap().clear_history(&task_id)
}
#[tauri::command]
async fn cleanup_run(
    state: tauri::State<'_, Shared>,
    run_id: String,
    terminate: bool,
) -> Result<()> {
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        shared.0.lock().unwrap().cleanup(&run_id, terminate)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn show(app: &tauri::AppHandle) {
    lightweight::show_main(app);
}

fn request_exit(app: tauri::AppHandle) {
    if EXIT_PENDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let shared = app.state::<Shared>().inner().clone();
    std::thread::spawn(move || match shared.shutdown() {
        Ok(()) => {
            EXIT_ALLOWED.store(true, Ordering::SeqCst);
            app.exit(0);
        }
        Err(e) => {
            let recreated = app.get_webview_window(lightweight::MAIN_LABEL).is_none();
            {
                let mut hub = shared.0.lock().unwrap();
                hub.shutting_down = false;
                if recreated {
                    hub.app_error = Some(e.clone());
                }
            }
            show(&app);
            let _ = app.emit("hub-error", e);
            EXIT_PENDING.store(false, Ordering::SeqCst);
        }
    });
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    request_exit(app);
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) -> Result<()> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> Result<()> {
    if window.is_maximized().map_err(|e| e.to_string())? {
        window.unmaximize().map_err(|e| e.to_string())
    } else {
        window.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) -> Result<()> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_is_maximized(window: tauri::WebviewWindow) -> Result<bool> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if process::handle_console_helper() {
        return;
    }
    let mut context = tauri::generate_context!();
    configure_tauri_config(context.config_mut(), tauri::is_dev());
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().skip(1).any(|arg| arg == AUTOSTART_ARG) {
                return;
            }
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || show(&app));
        }));
    #[cfg(not(windows))]
    let builder = builder.plugin(
        tauri_plugin_autostart::Builder::new()
            .args([AUTOSTART_ARG])
            .build(),
    );
    builder
        .on_page_load(|webview, payload| {
            if webview.label() == lightweight::MAIN_LABEL
                && payload.event() == tauri::webview::PageLoadEvent::Finished
                && payload.url().scheme() != "about"
            {
                lightweight::on_main_page_loaded(webview);
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::UpdateState::default())
        .setup(|app| {
            let dev = tauri::is_dev();
            let root = dirs::home_dir()
                .ok_or("无法找到用户主目录")?
                .join(".script-hub");
            let relaunch_show = updater::consume_relaunch_marker(&root);
            let shared = Shared(Arc::new(Mutex::new(
                Hub::open(root).map_err(std::io::Error::other)?,
            )));
            let (auto_ids, launch_at_login, lightweight_mode, valid) = {
                let hub = shared.0.lock().unwrap();
                (
                    hub.config
                        .tasks
                        .iter()
                        .filter(|t| t.auto_start)
                        .map(|t| t.id.clone())
                        .collect::<Vec<_>>(),
                    hub.config.settings.launch_at_login,
                    hub.config.settings.lightweight_mode,
                    hub.config_error.is_none(),
                )
            };
            lightweight::sync_enabled(app.handle(), lightweight_mode);
            app.manage(shared.clone());
            use tauri::{
                menu::{Menu, MenuItem},
                tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
            };
            let label = app_label("Script Hub", dev);
            let open = MenuItem::with_id(app, "show", format!("打开 {label}"), true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "停止任务并退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().ok_or("缺少托盘图标")?.clone())
                .tooltip(&label)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show(app),
                    "quit" => request_exit(app.clone()),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        show(tray.app_handle());
                    }
                })
                .build(app)?;
            if valid && let Err(e) = apply_autostart(app.handle(), launch_at_login) {
                shared.0.lock().unwrap().app_error = Some(e);
            }
            if relaunch_show || !std::env::args_os().skip(1).any(|arg| arg == AUTOSTART_ARG) {
                show(app.handle());
            } else {
                lightweight::on_hidden_startup(app.handle());
            }
            if valid {
                for id in auto_ids {
                    let shared = shared.clone();
                    std::thread::spawn(move || {
                        let _ = shared.start(&id);
                    });
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == lightweight::MAIN_LABEL
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                lightweight::hide_main(window);
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            save_config,
            reload_config,
            recover_config,
            preview_command,
            run_task,
            choose_path,
            import_file,
            delete_file,
            open_directory,
            read_output,
            clear_output,
            clear_history,
            cleanup_run,
            quit_app,
            window_minimize,
            window_toggle_maximize,
            window_close,
            window_is_maximized,
            updater::check_update,
            updater::install_update
        ])
        .build(context)
        .expect("无法初始化 Script Hub")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                match lightweight::classify_exit_request(code, EXIT_ALLOWED.load(Ordering::SeqCst))
                {
                    lightweight::ExitRequestAction::StayInTray => {
                        api.prevent_exit();
                    }
                    lightweight::ExitRequestAction::AllowExit => {}
                    lightweight::ExitRequestAction::RequestShutdown => {
                        api.prevent_exit();
                        request_exit(app.clone());
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_mode_labels_window_without_changing_identifier() {
        assert_eq!(app_label("Script Hub", false), "Script Hub");
        assert_eq!(app_label("Script Hub", true), "Script Hub (Dev)");

        let mut prod: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        configure_tauri_config(&mut prod, false);
        assert_eq!(prod.identifier, "com.scripthub.desktop");
        assert_eq!(prod.app.windows[0].title, "Script Hub");

        let mut dev: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        configure_tauri_config(&mut dev, true);
        assert_eq!(dev.identifier, "com.scripthub.desktop");
        assert_eq!(dev.app.windows[0].title, "Script Hub (Dev)");
    }
}
