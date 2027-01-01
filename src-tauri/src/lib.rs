mod hub;
mod lightweight;
mod links;
mod model;
mod process;
mod storage;
mod updater;
#[cfg(windows)]
mod windows_process;

use hub::{Hub, Shared, Snapshot};
use model::{Config, Preview, Task};
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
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
const DEV_ISOLATED_ENV: &str = "SCRIPT_HUB_DEV_ISOLATED";
const DEV_DATA_DIR_ENV: &str = "SCRIPT_HUB_DATA_DIR";
const DEFAULT_DATA_DIR_NAME: &str = ".script-hub";
const DEV_ISOLATED_DATA_DIR_NAME: &str = ".script-hub-dev";
static EXIT_ALLOWED: AtomicBool = AtomicBool::new(false);
static EXIT_PENDING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, PartialEq, Eq)]
struct RuntimeProfile {
    dev: bool,
    isolated: bool,
    custom_data_dir: Option<PathBuf>,
}

impl RuntimeProfile {
    fn from_env(dev: bool) -> Self {
        let isolated_flag = std::env::var(DEV_ISOLATED_ENV).ok();
        let data_dir = std::env::var_os(DEV_DATA_DIR_ENV);
        Self::resolve(dev, isolated_flag.as_deref(), data_dir.as_deref())
    }

    fn resolve(dev: bool, isolated_flag: Option<&str>, data_dir: Option<&OsStr>) -> Self {
        if !dev {
            return Self {
                dev: false,
                isolated: false,
                custom_data_dir: None,
            };
        }
        let custom_data_dir = parse_custom_data_dir(data_dir);
        let flag_disabled = isolated_flag.is_some_and(|raw| {
            matches!(
                raw.trim().to_ascii_lowercase().as_str(),
                "0" | "false" | "no" | "off"
            )
        });
        Self {
            dev: true,
            isolated: !flag_disabled || custom_data_dir.is_some(),
            custom_data_dir,
        }
    }

    fn identifier(&self, base: &str) -> String {
        if self.isolated {
            format!("{base}.dev")
        } else {
            base.to_string()
        }
    }

    fn label(&self, base: &str) -> String {
        if !self.dev {
            base.to_string()
        } else if self.isolated {
            format!("{base} (Dev Isolated)")
        } else {
            format!("{base} (Dev)")
        }
    }

    fn data_root(&self, home: Option<&Path>, cwd: Option<&Path>) -> Result<PathBuf> {
        if let Some(dir) = &self.custom_data_dir {
            return Ok(if dir.is_absolute() {
                dir.clone()
            } else if let Some(cwd) = cwd {
                cwd.join(dir)
            } else {
                dir.clone()
            });
        }
        let home = home.ok_or("无法找到用户主目录")?;
        let name = if self.isolated {
            DEV_ISOLATED_DATA_DIR_NAME
        } else {
            DEFAULT_DATA_DIR_NAME
        };
        Ok(home.join(name))
    }
}

fn parse_custom_data_dir(raw: Option<&OsStr>) -> Option<PathBuf> {
    let raw = raw?;
    if let Some(text) = raw.to_str() {
        let trimmed = text.trim();
        (!trimmed.is_empty()).then(|| PathBuf::from(trimmed))
    } else {
        Some(PathBuf::from(raw))
    }
}

#[tauri::command]
fn snapshot(state: tauri::State<Shared>) -> Result<Snapshot> {
    state.0.lock().unwrap().snapshot()
}

fn apply_dev_badge(icon: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    let width = icon.width();
    let height = icon.height();
    let expected_len = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    let mut rgba = icon.rgba().to_vec();
    if width == 0 || height == 0 || rgba.len() != expected_len {
        return tauri::image::Image::new_owned(rgba, width, height);
    }

    let size = width.min(height) as f32;
    let outer_r = (size * 0.20).max(2.0);
    let ring = (size * 0.045).max(1.0);
    let inner_r = (outer_r - ring).max(1.0);
    let cx = width as f32 - outer_r;
    let cy = height as f32 - outer_r;
    let reach = outer_r + 1.0;
    let x_start = (cx - reach).floor().max(0.0) as u32;
    let x_end = (cx + reach).ceil().min(width as f32) as u32;
    let y_start = (cy - reach).floor().max(0.0) as u32;
    let y_end = (cy + reach).ceil().min(height as f32) as u32;

    for y in y_start..y_end {
        for x in x_start..x_end {
            let dist = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            let outer_cov = (outer_r + 0.5 - dist).clamp(0.0, 1.0);
            if outer_cov <= 0.0 {
                continue;
            }
            let inner_cov = (inner_r + 0.5 - dist).clamp(0.0, 1.0);
            let idx = ((y * width + x) * 4) as usize;
            let pixel = &mut rgba[idx..idx + 4];
            blend_badge_pixel(pixel, [255, 255, 255], outer_cov);
            blend_badge_pixel(pixel, [249, 115, 22], inner_cov);
        }
    }

    tauri::image::Image::new_owned(rgba, width, height)
}

fn blend_badge_pixel(dst: &mut [u8], src: [u8; 3], coverage: f32) {
    let sa = coverage.clamp(0.0, 1.0);
    if sa <= 0.0 {
        return;
    }
    let da = dst[3] as f32 / 255.0;
    let out_a = sa + da * (1.0 - sa);
    if out_a <= 0.0 {
        return;
    }
    for (channel, &sc) in dst[..3].iter_mut().zip(&src) {
        let blended = (sc as f32 * sa + *channel as f32 * da * (1.0 - sa)) / out_a;
        *channel = blended.round().clamp(0.0, 255.0) as u8;
    }
    dst[3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

fn configure_tauri_config(config: &mut tauri::Config, profile: &RuntimeProfile) {
    if !profile.dev {
        return;
    }
    config.identifier = profile.identifier(&config.identifier);
    for window in &mut config.app.windows {
        window.title = profile.label(&window.title);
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
    let (previous_links, next_links, lightweight_mode, autostart_err) = {
        let mut hub = state.0.lock().unwrap();
        let old = hub.config.settings.launch_at_login;
        let next = config.settings.launch_at_login;
        let previous_links = hub.config.links.clone();
        hub.save(config, overwrite)?;
        let mut autostart_err = None;
        if (old != next || hub.app_error.is_some())
            && let Err(error) = apply_autostart(&app, next)
        {
            let mut rollback = hub.config.clone();
            rollback.settings.launch_at_login = old;
            hub.save(rollback, false)?;
            autostart_err = Some(error);
        } else {
            hub.app_error = None;
        }
        (
            previous_links,
            hub.config.links.clone(),
            hub.config.settings.lightweight_mode,
            autostart_err,
        )
    };
    lightweight::sync_enabled(&app, lightweight_mode);
    links::sync_windows_after_config_change(&app, &previous_links, &next_links);
    links::sync_tray_menu(&app);
    if let Some(error) = autostart_err {
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn reload_config(app: tauri::AppHandle, state: tauri::State<Shared>) -> Result<()> {
    let (previous_links, next_links, lightweight_mode, autostart_err) = {
        let mut hub = state.0.lock().unwrap();
        let previous_links = hub.config.links.clone();
        hub.reload()?;
        let autostart_err = apply_autostart(&app, hub.config.settings.launch_at_login).err();
        if autostart_err.is_none() {
            hub.app_error = None;
        }
        (
            previous_links,
            hub.config.links.clone(),
            hub.config.settings.lightweight_mode,
            autostart_err,
        )
    };
    lightweight::sync_enabled(&app, lightweight_mode);
    links::sync_windows_after_config_change(&app, &previous_links, &next_links);
    links::sync_tray_menu(&app);
    if let Some(error) = autostart_err {
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn recover_config(app: tauri::AppHandle, state: tauri::State<Shared>, backup: bool) -> Result<()> {
    let (previous_links, next_links, lightweight_mode, autostart_err) = {
        let mut hub = state.0.lock().unwrap();
        let previous_links = hub.config.links.clone();
        hub.recover(backup)?;
        let autostart_err = apply_autostart(&app, hub.config.settings.launch_at_login).err();
        if autostart_err.is_none() {
            hub.app_error = None;
        }
        (
            previous_links,
            hub.config.links.clone(),
            hub.config.settings.lightweight_mode,
            autostart_err,
        )
    };
    lightweight::sync_enabled(&app, lightweight_mode);
    links::sync_windows_after_config_change(&app, &previous_links, &next_links);
    links::sync_tray_menu(&app);
    if let Some(error) = autostart_err {
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
async fn open_link(app: tauri::AppHandle, link_id: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || links::open_or_focus_link_by_id(&app, &link_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_link_external(app: tauri::AppHandle, link_id: String) -> Result<()> {
    let url = {
        let shared = app.state::<Shared>();
        let hub = shared.0.lock().unwrap();
        if hub.config_error.is_some() {
            return Err("配置未正常加载，无法打开快捷链接".into());
        }
        let link = hub
            .config
            .links
            .iter()
            .find(|item| item.id == link_id)
            .ok_or_else(|| "未找到对应的快捷链接".to_string())?;
        model::parse_link_url(&link.url)?
    };
    tauri::async_runtime::spawn_blocking(move || {
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|e| format!("无法在系统浏览器中打开链接：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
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
    let profile = RuntimeProfile::from_env(tauri::is_dev());
    let mut context = tauri::generate_context!();
    configure_tauri_config(context.config_mut(), &profile);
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
        .setup(move |app| {
            let home = if profile.custom_data_dir.is_none() {
                dirs::home_dir()
            } else {
                None
            };
            let cwd = if profile
                .custom_data_dir
                .as_ref()
                .is_some_and(|dir| !dir.is_absolute())
            {
                std::env::current_dir().ok()
            } else {
                None
            };
            let root = profile.data_root(home.as_deref(), cwd.as_deref())?;
            if profile.isolated {
                eprintln!(
                    "Script Hub Dev Isolated: identifier={}, data_dir={}",
                    app.config().identifier,
                    root.display()
                );
            }
            let relaunch_show = updater::consume_relaunch_marker(&root);
            let shared = Shared(Arc::new(Mutex::new(
                Hub::open(root).map_err(std::io::Error::other)?,
            )));
            app.manage(profile.clone());
            let (auto_ids, launch_at_login, lightweight_mode, valid, initial_links) = {
                let hub = shared.0.lock().unwrap();
                let valid = hub.config_error.is_none();
                (
                    hub.config
                        .tasks
                        .iter()
                        .filter(|t| t.auto_start)
                        .map(|t| t.id.clone())
                        .collect::<Vec<_>>(),
                    hub.config.settings.launch_at_login,
                    hub.config.settings.lightweight_mode,
                    valid,
                    if valid {
                        hub.config.links.clone()
                    } else {
                        vec![]
                    },
                )
            };
            lightweight::sync_enabled(app.handle(), lightweight_mode);
            app.manage(shared.clone());
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
            let label = profile.label("Script Hub");
            let base_icon = app.default_window_icon().ok_or("缺少托盘图标")?;
            let runtime_icon = if profile.dev {
                let badged = apply_dev_badge(base_icon);
                app.manage(lightweight::WindowIcon(badged.clone()));
                badged
            } else {
                base_icon.clone()
            };
            if let Some(window) = app.get_webview_window(lightweight::MAIN_LABEL) {
                lightweight::apply_window_icon(app.handle(), &window);
            }
            let menu = links::build_tray_menu(app.handle(), &label, &initial_links)?;
            TrayIconBuilder::with_id(links::TRAY_ID)
                .icon(runtime_icon)
                .tooltip(&label)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let id = event.id.as_ref();
                    if id == links::MENU_SHOW_ID {
                        show(app);
                    } else if id == links::MENU_QUIT_ID {
                        request_exit(app.clone());
                    } else if let Some(link_id) = links::link_id_from_menu_id(id) {
                        let link_id = link_id.to_string();
                        let app = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            if let Err(err) = links::open_or_focus_link_by_id(&app, &link_id) {
                                links::report_tray_error(&app, err);
                            }
                        });
                    }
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
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. }
                if window.label() == lightweight::MAIN_LABEL =>
            {
                api.prevent_close();
                lightweight::hide_main(window);
            }
            tauri::WindowEvent::Destroyed => {
                links::on_window_destroyed(window.label());
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            save_config,
            reload_config,
            recover_config,
            open_link,
            open_link_external,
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
    fn prod_mode_ignores_dev_isolation_env_vars() {
        let profile =
            RuntimeProfile::resolve(false, Some("1"), Some(OsStr::new("/tmp/custom-script-hub")));
        assert!(!profile.dev);
        assert!(!profile.isolated);
        assert_eq!(
            profile.identifier("com.scripthub.desktop"),
            "com.scripthub.desktop"
        );
        assert_eq!(profile.label("Script Hub"), "Script Hub");
        let home = Path::new("/home/user");
        assert_eq!(
            profile.data_root(Some(home), None).unwrap(),
            home.join(".script-hub")
        );

        let mut prod: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        configure_tauri_config(&mut prod, &profile);
        assert_eq!(prod.identifier, "com.scripthub.desktop");
        assert_eq!(prod.app.windows[0].title, "Script Hub");
    }

    #[test]
    fn dev_mode_isolates_by_default() {
        let home = Path::new("/home/user");
        for flag in [
            None,
            Some(""),
            Some("   "),
            Some("1"),
            Some("true"),
            Some("maybe"),
        ] {
            let profile = RuntimeProfile::resolve(true, flag, Some(OsStr::new("   ")));
            assert!(profile.dev);
            assert!(profile.isolated);
            assert_eq!(
                profile.identifier("com.scripthub.desktop"),
                "com.scripthub.desktop.dev"
            );
            assert_eq!(profile.label("Script Hub"), "Script Hub (Dev Isolated)");
            assert_eq!(
                profile.data_root(Some(home), None).unwrap(),
                home.join(".script-hub-dev")
            );
        }

        let profile = RuntimeProfile::resolve(true, None, None);
        let mut dev: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        configure_tauri_config(&mut dev, &profile);
        assert_eq!(dev.identifier, "com.scripthub.desktop.dev");
        assert_eq!(dev.app.windows[0].title, "Script Hub (Dev Isolated)");
    }

    #[test]
    fn dev_mode_can_opt_out_of_isolation() {
        let home = Path::new("/home/user");
        for flag in ["0", "false", "FALSE", " no ", "off"] {
            let profile = RuntimeProfile::resolve(true, Some(flag), None);
            assert!(profile.dev);
            assert!(!profile.isolated);
            assert_eq!(
                profile.identifier("com.scripthub.desktop"),
                "com.scripthub.desktop"
            );
            assert_eq!(profile.label("Script Hub"), "Script Hub (Dev)");
            assert_eq!(
                profile.data_root(Some(home), None).unwrap(),
                home.join(".script-hub")
            );
        }

        let profile = RuntimeProfile::resolve(true, Some("0"), None);
        let mut dev: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        configure_tauri_config(&mut dev, &profile);
        assert_eq!(dev.identifier, "com.scripthub.desktop");
        assert_eq!(dev.app.windows[0].title, "Script Hub (Dev)");
    }

    #[test]
    fn dev_mode_custom_data_dir_implies_isolation() {
        let absolute_dir = std::env::temp_dir().join("script-hub-dev-custom");
        let profile = RuntimeProfile::resolve(true, Some("0"), Some(absolute_dir.as_os_str()));
        assert!(profile.isolated);
        assert_eq!(
            profile.identifier("com.scripthub.desktop"),
            "com.scripthub.desktop.dev"
        );
        assert_eq!(profile.label("Script Hub"), "Script Hub (Dev Isolated)");
        assert_eq!(profile.data_root(None, None).unwrap(), absolute_dir);

        let relative_profile =
            RuntimeProfile::resolve(true, None, Some(OsStr::new(" .tmp/dev-data ")));
        let cwd = std::env::temp_dir().join("workspace");
        assert!(relative_profile.isolated);
        assert_eq!(
            relative_profile.data_root(None, Some(&cwd)).unwrap(),
            cwd.join(".tmp/dev-data")
        );

        let default_profile = RuntimeProfile::resolve(true, None, None);
        assert!(default_profile.data_root(None, None).is_err());
    }

    #[test]
    fn dev_badge_draws_orange_dot_with_white_ring_without_modifying_corner() {
        let size = 64u32;
        let base_pixel = [77u8, 91, 184, 255];
        let mut rgba = Vec::with_capacity((size * size * 4) as usize);
        for _ in 0..(size * size) {
            rgba.extend_from_slice(&base_pixel);
        }
        let source = tauri::image::Image::new_owned(rgba, size, size);
        let badged = apply_dev_badge(&source);
        assert_eq!(badged.width(), size);
        assert_eq!(badged.height(), size);

        let pixel_at = |img: &tauri::image::Image<'_>, x: u32, y: u32| -> [u8; 4] {
            let idx = ((y * size + x) * 4) as usize;
            img.rgba()[idx..idx + 4].try_into().unwrap()
        };

        assert_eq!(pixel_at(&badged, 0, 0), base_pixel);
        let outer_r = size as f32 * 0.20;
        let ring = size as f32 * 0.045;
        let center = (size as f32 - outer_r) as u32;
        assert_eq!(pixel_at(&badged, center, center), [249, 115, 22, 255]);
        let ring_x = (size as f32 - ring * 0.5) as u32;
        assert_eq!(pixel_at(&badged, ring_x, center), [255, 255, 255, 255]);
        assert_eq!(pixel_at(&source, center, center), base_pixel);

        let empty = tauri::image::Image::new_owned(Vec::new(), 0, 0);
        let badged_empty = apply_dev_badge(&empty);
        assert_eq!(badged_empty.width(), 0);
        assert_eq!(badged_empty.height(), 0);
    }
}
