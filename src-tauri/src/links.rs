use crate::{
    RuntimeProfile,
    hub::Shared,
    model::{self, Link},
};
use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, OnceLock},
};
use tauri::{
    Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
    menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    webview::NewWindowResponse,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

pub const TRAY_ID: &str = "main-tray";
pub const MENU_SHOW_ID: &str = "show";
pub const MENU_QUIT_ID: &str = "quit";
pub const MENU_LINKS_SUBMENU_ID: &str = "links-submenu";
const MENU_LINK_PREFIX: &str = "link:";
const LINK_LABEL_PREFIX: &str = "link-";
const SUBMENU_THRESHOLD: usize = 8;
const TRAY_LABEL_MAX_CHARS: usize = 48;
const LINK_WINDOW_WIDTH: f64 = 1200.0;
const LINK_WINDOW_HEIGHT: f64 = 800.0;

// Only ever acquired on worker threads (`spawn_blocking`), never on the main event loop thread,
// so WebView2 synchronous window creation cannot deadlock against another caller.
static LINK_WINDOW_LOCK: Mutex<()> = Mutex::new(());
// Pure leaf lock: never nests other locks or calls Tauri APIs while held, so main-thread
// `WindowEvent::Destroyed` handlers can safely clean up entries.
static LINK_APPLIED_URLS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn applied_urls() -> &'static Mutex<HashMap<String, String>> {
    LINK_APPLIED_URLS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn window_label(link_id: &str) -> String {
    format!("{LINK_LABEL_PREFIX}{link_id}")
}

pub fn link_id_from_window_label(label: &str) -> Option<&str> {
    label.strip_prefix(LINK_LABEL_PREFIX)
}

pub fn menu_id(link_id: &str) -> String {
    format!("{MENU_LINK_PREFIX}{link_id}")
}

pub fn link_id_from_menu_id(id: &str) -> Option<&str> {
    id.strip_prefix(MENU_LINK_PREFIX)
}

pub fn on_window_destroyed(label: &str) {
    if let Some(link_id) = link_id_from_window_label(label) {
        applied_urls()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(link_id);
    }
}

pub fn format_tray_label(name: &str) -> String {
    let trimmed = name.trim();
    let truncated = if trimmed.chars().count() > TRAY_LABEL_MAX_CHARS {
        let prefix: String = trimmed
            .chars()
            .take(TRAY_LABEL_MAX_CHARS.saturating_sub(1))
            .collect();
        format!("{}…", prefix.trim_end())
    } else {
        trimmed.to_string()
    };
    #[cfg(windows)]
    {
        // Escape Win32 mnemonic prefix so '&' renders literally in tray menus.
        truncated.replace('&', "&&")
    }
    #[cfg(not(windows))]
    {
        truncated
    }
}

pub fn build_tray_menu(
    app: &tauri::AppHandle,
    app_label: &str,
    links: &[Link],
) -> tauri::Result<Menu<tauri::Wry>> {
    let open = MenuItem::with_id(
        app,
        MENU_SHOW_ID,
        format!("打开 {app_label}"),
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, MENU_QUIT_ID, "停止任务并退出", true, None::<&str>)?;
    let tray_links: Vec<&Link> = links.iter().filter(|link| link.show_in_tray).collect();
    if tray_links.is_empty() {
        return Menu::with_items(app, &[&open, &quit]);
    }

    let sep_top = PredefinedMenuItem::separator(app)?;
    let sep_bottom = PredefinedMenuItem::separator(app)?;
    let link_items: Vec<MenuItem<tauri::Wry>> = tray_links
        .iter()
        .map(|link| {
            MenuItem::with_id(
                app,
                menu_id(&link.id),
                format_tray_label(&link.name),
                true,
                None::<&str>,
            )
        })
        .collect::<tauri::Result<Vec<_>>>()?;

    if link_items.len() > SUBMENU_THRESHOLD {
        let refs: Vec<&dyn IsMenuItem<tauri::Wry>> = link_items
            .iter()
            .map(|item| item as &dyn IsMenuItem<tauri::Wry>)
            .collect();
        let submenu =
            Submenu::with_id_and_items(app, MENU_LINKS_SUBMENU_ID, "快捷链接", true, &refs)?;
        Menu::with_items(app, &[&open, &sep_top, &submenu, &sep_bottom, &quit])
    } else {
        let mut items: Vec<&dyn IsMenuItem<tauri::Wry>> = Vec::with_capacity(link_items.len() + 4);
        items.push(&open);
        items.push(&sep_top);
        for item in &link_items {
            items.push(item);
        }
        items.push(&sep_bottom);
        items.push(&quit);
        Menu::with_items(app, &items)
    }
}

pub fn sync_tray_menu(app: &tauri::AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        sync_tray_menu_on_main_thread(&handle);
    });
}

fn sync_tray_menu_on_main_thread(app: &tauri::AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let links = {
        let shared = app.state::<Shared>();
        let hub = shared.0.lock().unwrap();
        if hub.config_error.is_none() {
            hub.config.links.clone()
        } else {
            vec![]
        }
    };
    let app_label = app.state::<RuntimeProfile>().label("Script Hub");
    match build_tray_menu(app, &app_label, &links) {
        Ok(menu) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                eprintln!("Script Hub tray menu update failed: {err}");
            }
        }
        Err(err) => {
            eprintln!("Script Hub tray menu build failed: {err}");
        }
    }
}

pub fn sync_windows_after_config_change(
    app: &tauri::AppHandle,
    previous_links: &[Link],
    next_links: &[Link],
) {
    let next_ids: HashSet<&str> = next_links.iter().map(|link| link.id.as_str()).collect();
    let removed_ids: Vec<String> = previous_links
        .iter()
        .filter(|link| !next_ids.contains(link.id.as_str()))
        .map(|link| link.id.clone())
        .collect();
    let prev_names: HashMap<&str, &str> = previous_links
        .iter()
        .map(|link| (link.id.as_str(), link.name.as_str()))
        .collect();
    let renamed: Vec<(String, String)> = next_links
        .iter()
        .filter(|link| prev_names.get(link.id.as_str()).copied() != Some(link.name.as_str()))
        .map(|link| (link.id.clone(), link.name.clone()))
        .collect();

    if removed_ids.is_empty() && renamed.is_empty() {
        return;
    }

    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let profile = handle.state::<RuntimeProfile>();
        for id in removed_ids {
            applied_urls()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            if let Some(window) = handle.get_webview_window(&window_label(&id)) {
                // Destroy instead of close so a page's beforeunload prompt cannot leave an orphan window.
                let _ = window.destroy();
            }
        }
        for (id, name) in renamed {
            if let Some(window) = handle.get_webview_window(&window_label(&id)) {
                let _ = window.set_title(&profile.label(&name));
            }
        }
    });
}

fn load_latest_link(app: &tauri::AppHandle, link_id: &str) -> Result<(Link, String), String> {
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
        .cloned()
        .ok_or_else(|| "未找到对应的快捷链接".to_string())?;
    let title = app.state::<RuntimeProfile>().label(&link.name);
    Ok((link, title))
}

pub fn open_or_focus_link_by_id(app: &tauri::AppHandle, link_id: &str) -> Result<(), String> {
    // Lock ordering: LINK_WINDOW_LOCK -> HUB_LOCK (immediately dropped) -> Tauri window APIs.
    // Main thread never acquires LINK_WINDOW_LOCK, avoiding AB-BA deadlocks and TOCTOU races.
    let _guard = LINK_WINDOW_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (link, title) = load_latest_link(app, link_id)?;
    let parsed_url = model::parse_link_url(&link.url)?;
    let label = window_label(&link.id);

    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.set_title(&title);
        let needs_navigate = applied_urls()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&link.id)
            .map(String::as_str)
            != Some(link.url.as_str());
        if needs_navigate {
            window
                .navigate(parsed_url)
                .map_err(|e| format!("无法导航到更新后的链接地址：{e}"))?;
            applied_urls()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(link.id.clone(), link.url.clone());
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }

    let app_for_new_win = app.clone();
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(parsed_url))
        .title(&title)
        .inner_size(LINK_WINDOW_WIDTH, LINK_WINDOW_HEIGHT)
        .center()
        .decorations(true)
        .focused(true)
        .on_navigation(|url| url.as_str() == "about:blank" || model::is_allowed_link_url(url))
        .on_new_window(move |url, _features| {
            if model::is_allowed_link_url(&url) {
                let handle = app_for_new_win.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = handle.opener().open_url(url.as_str(), None::<&str>);
                });
            }
            NewWindowResponse::Deny
        })
        .build()
        .map_err(|e| format!("无法打开快捷链接窗口：{e}"))?;

    crate::lightweight::apply_window_icon(app, &window);
    match load_latest_link(app, &link.id) {
        Ok((latest, latest_title)) => {
            if latest_title != title {
                let _ = window.set_title(&latest_title);
            }
            if latest.url != link.url {
                let latest_url = model::parse_link_url(&latest.url)?;
                window
                    .navigate(latest_url)
                    .map_err(|e| format!("无法导航到更新后的链接地址：{e}"))?;
            }
            applied_urls()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(latest.id, latest.url);
            Ok(())
        }
        Err(err) => {
            applied_urls()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&link.id);
            let _ = window.destroy();
            Err(err)
        }
    }
}

pub fn report_tray_error(app: &tauri::AppHandle, err: String) {
    eprintln!("Script Hub link error: {err}");
    if app
        .get_webview_window(crate::lightweight::MAIN_LABEL)
        .is_some()
    {
        let _ = app.emit("hub-error", err);
    } else {
        app.dialog()
            .message(err)
            .title("打开快捷链接失败")
            .kind(MessageDialogKind::Error)
            .show(|_| {});
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_and_menu_id_roundtrip_without_collision() {
        assert_eq!(window_label("abc-123"), "link-abc-123");
        assert_eq!(link_id_from_window_label("link-abc-123"), Some("abc-123"));
        assert_eq!(link_id_from_window_label("main"), None);

        assert_eq!(menu_id("abc-123"), "link:abc-123");
        assert_eq!(link_id_from_menu_id("link:abc-123"), Some("abc-123"));
        assert_eq!(link_id_from_menu_id(MENU_SHOW_ID), None);
        assert_eq!(link_id_from_menu_id(MENU_QUIT_ID), None);
        assert_eq!(link_id_from_menu_id(MENU_LINKS_SUBMENU_ID), None);
    }

    #[test]
    fn format_tray_label_truncates_by_chars_safely() {
        let short = "管理后台";
        assert_eq!(format_tray_label(short), "管理后台");

        let long = "中文测试名称".repeat(12);
        let formatted = format_tray_label(&long);
        assert_eq!(formatted.chars().count(), TRAY_LABEL_MAX_CHARS);
        assert!(formatted.ends_with('…'));

        #[cfg(windows)]
        assert_eq!(format_tray_label("API & Logs"), "API && Logs");
        #[cfg(not(windows))]
        assert_eq!(format_tray_label("API & Logs"), "API & Logs");
    }
}
