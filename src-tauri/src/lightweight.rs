use std::{
    sync::{
        Condvar, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Manager, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindowBuilder};

pub const MAIN_LABEL: &str = "main";
pub struct WindowIcon(pub tauri::image::Image<'static>);

pub fn apply_window_icon(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    if let Some(icon) = app.try_state::<WindowIcon>() {
        let _ = window.set_icon(icon.0.clone());
    }
}
const RECLAIM_DELAY: Duration = Duration::from_secs(60);
const UPDATE_BUSY_DEFER: Duration = Duration::from_secs(30);
#[cfg(any(windows, test))]
const REVEAL_FALLBACK_DELAY: Duration = Duration::from_millis(1500);

static ENABLED: AtomicBool = AtomicBool::new(true);
static GENERATION: AtomicU64 = AtomicU64::new(0);
static PENDING_REVEAL: AtomicBool = AtomicBool::new(false);
static NEEDS_GEOMETRY_RESTORE: AtomicBool = AtomicBool::new(false);
static SAVED_GEOMETRY: Mutex<Option<SavedGeometry>> = Mutex::new(None);
// Only ever acquired on worker threads (`spawn_blocking`), never on the main event loop thread,
// so WebView2 synchronous CreateWindow dispatch cannot deadlock against another caller.
static RECREATE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq)]
struct SavedGeometry {
    position: Option<PhysicalPosition<i32>>,
    size: Option<PhysicalSize<u32>>,
    maximized: bool,
}

struct TimerState {
    app: Option<tauri::AppHandle>,
    deadline: Option<Instant>,
    generation: u64,
}

fn timer_coordinator() -> &'static (Mutex<TimerState>, Condvar) {
    static TIMER: OnceLock<(Mutex<TimerState>, Condvar)> = OnceLock::new();
    TIMER.get_or_init(|| {
        let pair = (
            Mutex::new(TimerState {
                app: None,
                deadline: None,
                generation: 0,
            }),
            Condvar::new(),
        );
        std::thread::Builder::new()
            .name("script-hub-lightweight".into())
            .spawn(timer_worker)
            .expect("spawn lightweight timer thread");
        pair
    })
}

fn timer_worker() {
    let (lock, cvar) = timer_coordinator();
    loop {
        let (app, generation) = {
            let mut state = lock.lock().unwrap();
            loop {
                let Some(deadline) = state.deadline else {
                    state = cvar.wait(state).unwrap();
                    continue;
                };
                let now = Instant::now();
                if deadline > now {
                    let (next_state, _) = cvar.wait_timeout(state, deadline - now).unwrap();
                    state = next_state;
                    continue;
                }
                state.deadline = None;
                break (state.app.clone(), state.generation);
            }
        };

        if !ENABLED.load(Ordering::Acquire) || GENERATION.load(Ordering::Acquire) != generation {
            continue;
        }
        let Some(app) = app else {
            continue;
        };
        if app
            .try_state::<crate::updater::UpdateState>()
            .is_some_and(|state| state.is_busy())
        {
            schedule_reclaim_after(&app, generation, UPDATE_BUSY_DEFER);
            continue;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            reclaim_main_on_main_thread(&handle, generation);
        });
    }
}

fn schedule_reclaim_after(app: &tauri::AppHandle, generation: u64, delay: Duration) {
    let (lock, cvar) = timer_coordinator();
    let mut state = lock.lock().unwrap();
    state.app = Some(app.clone());
    state.generation = generation;
    state.deadline = Some(Instant::now() + delay);
    cvar.notify_all();
}

fn cancel_reclaim() -> u64 {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let (lock, cvar) = timer_coordinator();
    let mut state = lock.lock().unwrap();
    state.deadline = None;
    state.generation = generation;
    cvar.notify_all();
    generation
}

fn reclaim_main_on_main_thread(app: &tauri::AppHandle, expected_generation: u64) {
    if !ENABLED.load(Ordering::Acquire)
        || GENERATION.load(Ordering::Acquire) != expected_generation
        || PENDING_REVEAL.load(Ordering::Acquire)
    {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        return;
    }
    let _ = window.destroy();
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitRequestAction {
    StayInTray,
    AllowExit,
    RequestShutdown,
}

pub fn classify_exit_request(code: Option<i32>, exit_allowed: bool) -> ExitRequestAction {
    match code {
        // Destroying the last window in lightweight mode emits ExitRequested with code None.
        None => ExitRequestAction::StayInTray,
        Some(c) if exit_allowed || c == tauri::RESTART_EXIT_CODE => ExitRequestAction::AllowExit,
        Some(_) => ExitRequestAction::RequestShutdown,
    }
}

pub fn sync_enabled(app: &tauri::AppHandle, enabled: bool) {
    let previous = ENABLED.swap(enabled, Ordering::SeqCst);
    if !enabled {
        cancel_reclaim();
        return;
    }
    if !previous
        && let Some(window) = app.get_webview_window(MAIN_LABEL)
        && !window.is_visible().unwrap_or(true)
    {
        let generation = cancel_reclaim();
        schedule_reclaim_after(app, generation, RECLAIM_DELAY);
    }
}

pub fn on_hidden_startup(app: &tauri::AppHandle) {
    #[cfg(windows)]
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.set_skip_taskbar(true);
    }
    if ENABLED.load(Ordering::Acquire) {
        let generation = cancel_reclaim();
        schedule_reclaim_after(app, generation, RECLAIM_DELAY);
    }
}

pub fn hide_main(window: &tauri::Window) {
    let generation = cancel_reclaim();
    record_geometry(window);
    let _ = window.hide();
    #[cfg(windows)]
    let _ = window.set_skip_taskbar(true);
    let app = window.app_handle();
    if ENABLED.load(Ordering::Acquire) {
        schedule_reclaim_after(app, generation, RECLAIM_DELAY);
    }
}

pub fn show_main(app: &tauri::AppHandle) {
    cancel_reclaim();
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        reveal_main_window(&window);
        return;
    }
    PENDING_REVEAL.store(true, Ordering::SeqCst);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        recreate_and_show_main(&app);
    });
}

pub fn on_main_page_loaded(webview: &tauri::Webview) {
    let app = webview.app_handle();
    let Some(main_window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if PENDING_REVEAL.swap(false, Ordering::SeqCst) {
        reveal_main_window(&main_window);
    }
}

fn recreate_and_show_main(app: &tauri::AppHandle) {
    let _guard = RECREATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        PENDING_REVEAL.store(false, Ordering::SeqCst);
        reveal_main_window(&window);
        return;
    }
    let Some(window_config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_LABEL)
        .or_else(|| app.config().app.windows.first())
        .cloned()
    else {
        PENDING_REVEAL.store(false, Ordering::SeqCst);
        return;
    };

    let builder = match WebviewWindowBuilder::from_config(app, &window_config) {
        Ok(builder) => builder,
        Err(_) => {
            PENDING_REVEAL.store(false, Ordering::SeqCst);
            return;
        }
    };
    NEEDS_GEOMETRY_RESTORE.store(true, Ordering::SeqCst);
    let Ok(window) = builder.build() else {
        NEEDS_GEOMETRY_RESTORE.store(false, Ordering::SeqCst);
        PENDING_REVEAL.store(false, Ordering::SeqCst);
        return;
    };
    apply_window_icon(app, &window);

    #[cfg(not(windows))]
    if PENDING_REVEAL.swap(false, Ordering::SeqCst) {
        reveal_main_window(&window);
    }

    #[cfg(windows)]
    {
        let app_handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(REVEAL_FALLBACK_DELAY);
            if PENDING_REVEAL.swap(false, Ordering::SeqCst) {
                let handle = app_handle.clone();
                let _ = app_handle.run_on_main_thread(move || {
                    if let Some(main_window) = handle.get_webview_window(MAIN_LABEL) {
                        reveal_main_window(&main_window);
                    }
                });
            }
        });
    }
}

fn reveal_main_window(window: &tauri::WebviewWindow) {
    PENDING_REVEAL.store(false, Ordering::SeqCst);
    let restored = NEEDS_GEOMETRY_RESTORE.swap(false, Ordering::SeqCst);
    if restored {
        restore_geometry_before_show(window);
    }
    #[cfg(windows)]
    let _ = window.set_skip_taskbar(false);
    let _ = window.unminimize();
    let _ = window.show();
    if restored
        && SAVED_GEOMETRY
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|geometry| geometry.maximized)
    {
        let _ = window.maximize();
    }
    let _ = window.set_focus();
}

fn record_geometry(window: &tauri::Window) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let Ok(size) = window.inner_size() else {
        return;
    };
    if size.width == 0 || size.height == 0 {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut saved = SAVED_GEOMETRY.lock().unwrap();
    if maximized && let Some(previous) = saved.as_mut() {
        previous.maximized = true;
        return;
    }
    *saved = Some(SavedGeometry {
        position: window.outer_position().ok(),
        size: Some(size),
        maximized,
    });
}

fn restore_geometry_before_show(window: &tauri::WebviewWindow) {
    let saved = SAVED_GEOMETRY.lock().unwrap().clone();
    let Some(saved) = saved else {
        return;
    };
    if let Some(size) = saved.size
        && size.width > 0
        && size.height > 0
    {
        let _ = window.set_size(Size::Physical(size));
    }
    if let Some(position) = saved.position {
        let _ = window.set_position(Position::Physical(position));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_request_classification_keeps_tray_alive_when_last_window_destroyed() {
        assert_eq!(
            classify_exit_request(None, false),
            ExitRequestAction::StayInTray
        );
        assert_eq!(
            classify_exit_request(None, true),
            ExitRequestAction::StayInTray
        );
        assert_eq!(
            classify_exit_request(Some(tauri::RESTART_EXIT_CODE), false),
            ExitRequestAction::AllowExit
        );
        assert_eq!(
            classify_exit_request(Some(0), true),
            ExitRequestAction::AllowExit
        );
        assert_eq!(
            classify_exit_request(Some(0), false),
            ExitRequestAction::RequestShutdown
        );
    }

    #[test]
    fn reclaim_constants_are_positive_and_sensible() {
        assert!(RECLAIM_DELAY >= Duration::from_secs(30));
        assert!(UPDATE_BUSY_DEFER >= Duration::from_secs(10));
        assert!(REVEAL_FALLBACK_DELAY >= Duration::from_millis(500));
    }
}
