mod agent_connect;
mod widgets;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    webview::DownloadEvent,
    Emitter, Listener, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
#[cfg(not(debug_assertions))]
use tauri_plugin_updater::UpdaterExt;

use agent_connect::{detect_installed_agents, install_remnus_skill, run_claude_connect, write_agent_config};

/// Arguments of every webview. WebView2 creates all webviews of one profile with the same
/// options, so the main window and each widget must pass exactly these.
pub(crate) const WEBVIEW_BROWSER_ARGS: &str =
    "--disable-spell-checking --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// Passed by the OS session start (autostart): stay in the tray, open only the widgets.
const AUTOSTART_ARG: &str = "--autostart";

/// Holds the user-chosen download directory (None ⇒ the platform default
/// Downloads folder). Persisted to a small text file in the app config dir so
/// it survives restarts; loaded into this state on startup.
#[derive(Default)]
struct DownloadConfig {
    dir: Mutex<Option<PathBuf>>,
}

/// Path of the file that persists the chosen download directory.
fn download_config_path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("download-dir.txt"))
}

/// Persist (or clear) the chosen download directory to disk.
fn persist_download_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>, dir: &Option<PathBuf>) {
    if let Some(cfg) = download_config_path(app) {
        match dir {
            Some(p) => {
                if let Some(parent) = cfg.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let _ = fs::write(&cfg, p.to_string_lossy().as_bytes());
            }
            None => {
                let _ = fs::remove_file(&cfg);
            }
        }
    }
}

/// Return the currently configured custom download directory, if any.
#[tauri::command]
fn get_download_dir(state: State<DownloadConfig>) -> Option<String> {
    state
        .dir
        .lock()
        .ok()?
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
}

/// Open a native folder picker, store the chosen directory (in memory + on
/// disk) and return it. Returns `None` if the user cancels.
#[tauri::command]
fn pick_download_dir(app: tauri::AppHandle, state: State<DownloadConfig>) -> Option<String> {
    let folder = app.dialog().file().blocking_pick_folder()?;
    let path = folder.into_path().ok()?;
    if let Ok(mut guard) = state.dir.lock() {
        *guard = Some(path.clone());
    }
    persist_download_dir(&app, &Some(path.clone()));
    Some(path.to_string_lossy().to_string())
}

/// Clear the custom download directory, reverting to the platform default.
#[tauri::command]
fn reset_download_dir(app: tauri::AppHandle, state: State<DownloadConfig>) {
    if let Ok(mut guard) = state.dir.lock() {
        *guard = None;
    }
    persist_download_dir(&app, &None);
}

/// Reveal a downloaded file in the OS file manager.
///
/// On Windows, `SHOpenFolderAndSelectItems` (used by `reveal_item_in_dir`) requires
/// an STA COM apartment, but Tauri command handlers run on MTA Tokio threads — the
/// call silently fails. `explorer.exe /select` is equally unreliable on Windows 11:
/// it routes through the existing Explorer instance via DDE; if that handoff fails
/// the process spawns and exits without opening any window, but `spawn().is_ok()`
/// returns true so we would incorrectly report success. Opening the parent folder
/// directly with `ShellExecuteW` (what `open_path` uses for directories) has no
/// COM-apartment restriction and always opens Explorer to that folder.
///
/// On Windows we use `explorer /select,` to select the file in its folder.
/// On macOS/Linux `reveal_item_in_dir` works correctly; we fall back to opening
/// the parent folder if it doesn't.
///
/// Most WebView downloads now go straight to the system browser (see the
/// `on_download` handler), so this only runs for blob:/data: downloads that were
/// saved in-app.
/// Gives the main window its large (taskbar / Alt+Tab) icon on Windows.
///
/// The window is built with only the small icon set (`WM_GETICON(ICON_BIG)` returned 0 on
/// v0.1.21), so the taskbar showed a blank page instead of the Remnus mark. The large icon
/// is loaded from the exe's own icon resource — tauri-build embeds the bundle icon as
/// group id 32512 (checked on the installed v0.1.21 exe) — at the system's large-icon size.
/// Raw Win32 FFI keeps this free of a new dependency; a failure just leaves the old look.
#[cfg(target_os = "windows")]
fn apply_taskbar_icon(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    #[link(name = "user32")]
    extern "system" {
        fn LoadImageW(hinst: *mut c_void, name: *const u16, kind: u32, cx: i32, cy: i32, flags: u32) -> *mut c_void;
        fn SendMessageW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn GetSystemMetrics(index: i32) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    }

    const WM_SETICON: u32 = 0x0080;
    const ICON_BIG: usize = 1;
    const IMAGE_ICON: u32 = 1;
    const LR_SHARED: u32 = 0x0000_8000;
    const SM_CXICON: i32 = 11;
    const SM_CYICON: i32 = 12;
    const APP_ICON_ID: usize = 32512; // MAKEINTRESOURCEW(32512)

    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as *mut c_void;
    unsafe {
        let module = GetModuleHandleW(std::ptr::null());
        let icon = LoadImageW(
            module,
            APP_ICON_ID as *const u16,
            IMAGE_ICON,
            GetSystemMetrics(SM_CXICON),
            GetSystemMetrics(SM_CYICON),
            LR_SHARED,
        );
        if !icon.is_null() {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG, icon as isize);
        }
    }
}

#[tauri::command]
// `app` is only used by the non-Windows reveal path.
#[cfg_attr(windows, allow(unused_variables))]
fn reveal_download(app: tauri::AppHandle, path: String) -> Result<(), String> {
    // `path` arrives from JS, so treat it as untrusted: only reveal something
    // that actually exists, and never let a quote escape the argument below.
    let target = PathBuf::from(&path);
    if !target.is_file() {
        return Err("file not found".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        if path.contains('"') {
            return Err("invalid path".to_string());
        }

        // `.arg()` applies MSVC argument escaping, which turns
        // `/select,C:\a b\f.txt` into `"/select,C:\a b\f.txt"` — Explorer parses
        // that as a single malformed switch, opens nothing, and still reports a
        // successful spawn, so the button silently did nothing. Explorer wants the
        // path quoted *inside* the switch, so pass the argument through verbatim.
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", &path))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let parent = target
            .parent()
            .map(|p| p.to_path_buf())
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| target.clone());

        if app.opener().reveal_item_in_dir(&path).is_ok() {
            return Ok(());
        }
        app.opener()
            .open_path(parent.to_string_lossy().to_string(), None::<&str>)
            .map_err(|e| e.to_string())
    }
}

/// Exit the application cleanly. Called from the UpdateBanner after an
/// update has been downloaded and installed — the user clicks "Quit & Reopen"
/// which triggers this command instead of the tray-hide CloseRequested path.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// Bring the existing main window to the foreground (used when a second
/// instance is launched or the tray icon is clicked).
fn focus_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// `remnus://open?workspace=<id>` — sent by `npx remnus open` (and the Claude Code
/// session hook that runs it) so a project opens here, in the user's own session.
///
/// The link only ever carries a workspace id. It is shape-checked here and again by the
/// page, and the page builds the path (`/w/<id>`) itself on the app's own origin — a deep
/// link can be fired by any website or program, so nothing in it may choose where the
/// webview goes.
#[derive(Default)]
struct DesktopOpen {
    inner: Mutex<DesktopOpenState>,
}

#[derive(Default)]
struct DesktopOpenState {
    /// Set once the page says it is listening (`desktop-open-ready`).
    web_ready: bool,
    /// A workspace asked for before that: the app was closed, or still loading.
    pending: Option<String>,
    /// The last one handled. A running app receives each link twice — through the
    /// deep-link plugin's own event and through the single-instance argv loop below —
    /// and must open it once.
    last: Option<(String, Instant)>,
}

const OPEN_EVENT: &str = "desktop-open-workspace";

fn is_workspace_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn handle_open_link<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &url::Url) {
    let Some(id) = url
        .query_pairs()
        .find(|(k, _)| k == "workspace")
        .map(|(_, v)| v.into_owned())
    else {
        return;
    };
    if !is_workspace_id(&id) {
        return;
    }

    let state = app.state::<DesktopOpen>();
    let send_now = {
        let Ok(mut s) = state.inner.lock() else { return };
        if let Some((prev, at)) = &s.last {
            if *prev == id && at.elapsed() < Duration::from_secs(3) {
                return;
            }
        }
        s.last = Some((id.clone(), Instant::now()));
        if !s.web_ready {
            s.pending = Some(id.clone());
        }
        s.web_ready
    };

    focus_main_window(app);
    if send_now {
        let _ = app.emit_to("main", OPEN_EVENT, serde_json::json!({ "workspaceId": id }));
    }
}

/// Handle a `remnus://` deep-link URL. `remnus://open?…` opens a workspace (above);
/// `remnus://auth?token=<jwt>` navigates the main webview to the client-activate
/// endpoint. Shared between the macOS `on_open_url` handler and the Windows/Linux
/// single-instance argv path.
fn handle_deep_link_url<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &url::Url) {
    if url.scheme() != "remnus" {
        return;
    }
    if url.host_str() == Some("open") {
        handle_open_link(app, url);
        return;
    }
    let token = url
        .query_pairs()
        .find(|(k, _)| k == "token")
        .map(|(_, v)| v.into_owned());
    if let Some(token) = token {
        #[cfg(not(debug_assertions))]
        let base = "https://remnus.com/api/auth/client-activate";
        #[cfg(debug_assertions)]
        let base = "http://localhost:3000/api/auth/client-activate";
        // Build a parsed URL and navigate via the typed API instead of
        // interpolating the token into a JS string (eval) — avoids code
        // injection from a crafted remnus:// deep-link (argv on Windows/Linux).
        // The token is set via the URL API so it is properly percent-encoded and
        // cannot inject extra query params / fragments.
        if let Ok(mut target) = url::Url::parse(base) {
            target.query_pairs_mut().append_pair("token", &token);
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
                let _ = w.navigate(target);
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // MUST be the first plugin. When a second instance is launched, this
        // callback runs in the already-running (primary) instance and the new
        // process exits immediately — preventing duplicate windows/processes.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // Windows/Linux deliver deep-link URLs as a process argument to the
            // second instance; forward any remnus:// URL to the primary window.
            for arg in &argv {
                if let Ok(url) = url::Url::parse(arg) {
                    if url.scheme() == "remnus" {
                        handle_deep_link_url(app, &url);
                    }
                }
            }
            focus_main_window(app);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .manage(DownloadConfig::default())
        .manage(DesktopOpen::default())
        .manage(widgets::WidgetStore::default())
        .setup(|app| {
            // Restore the persisted custom download directory (if any) into state.
            if let Some(cfg) = download_config_path(app.handle()) {
                if let Ok(saved) = fs::read_to_string(&cfg) {
                    let trimmed = saved.trim().to_string();
                    if !trimmed.is_empty() {
                        if let Ok(mut guard) = app.state::<DownloadConfig>().dir.lock() {
                            *guard = Some(PathBuf::from(trimmed));
                        }
                    }
                }
            }

            widgets::load(app.handle());
            // Started with the OS session: the app waits in the tray, only the widgets show.
            let started_by_autostart = std::env::args().any(|a| a == AUTOSTART_ARG);

            #[cfg(debug_assertions)]
            let url = "http://localhost:3000/tauri-app";
            #[cfg(not(debug_assertions))]
            let url = "https://remnus.com/tauri-app";

            let window = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(url.parse().unwrap()),
            )
            .title("Remnus")
            .inner_size(1280.0, 800.0)
            .min_inner_size(900.0, 600.0)
            .center()
            .visible(!started_by_autostart)
            .decorations(false)
            .shadow(true)
            // Disable Tauri's OS-level drag-and-drop interception so the WebView
            // receives native HTML5 dragover/drop events. Without this, kanban/
            // calendar card dragging and the Notion-import file drop silently fail
            // in the desktop app (they work in the browser).
            .disable_drag_drop_handler()
            .additional_browser_args(WEBVIEW_BROWSER_ARGS)
            // Downloads triggered from the WebView are handed to the system
            // browser, which has a real download UI (progress, history, "show in
            // folder") instead of the in-app toast whose "show in folder" cannot
            // be made reliable — see `reveal_download`.
            //
            // Only http(s) can be delegated: a blob:/data: URL is owned by the
            // WebView process and means nothing to another program, so those keep
            // the in-app path (save to the configured folder, then toast).
            .on_download(|webview, event| {
                match event {
                    DownloadEvent::Requested { url, destination } => {
                        if matches!(url.scheme(), "http" | "https") {
                            let app = webview.app_handle();
                            if app.opener().open_url(url.to_string(), None::<&str>).is_ok() {
                                return false; // cancel the WebView download
                            }
                            // Browser handoff failed — fall through and save in-app.
                        }

                        // Redirect the download into the user-chosen folder, if set,
                        // keeping the original filename the WebView picked.
                        let app = webview.app_handle();
                        if let Ok(guard) = app.state::<DownloadConfig>().dir.lock() {
                            if let Some(dir) = guard.as_ref() {
                                if let Some(filename) = destination.file_name() {
                                    *destination = dir.join(filename);
                                }
                            }
                        }
                        true
                    }
                    DownloadEvent::Finished { path, success, .. } => {
                        let path_str = path.as_ref().map(|p| p.to_string_lossy().to_string());
                        let name = path
                            .as_ref()
                            .and_then(|p| p.file_name())
                            .map(|f| f.to_string_lossy().to_string());
                        let _ = webview.app_handle().emit_to(
                            "main",
                            "download-finished",
                            serde_json::json!({
                                "success": success,
                                "path": path_str,
                                "name": name,
                            }),
                        );
                        true
                    }
                    _ => true,
                }
            })
            .build()?;

            #[cfg(target_os = "windows")]
            apply_taskbar_icon(&window);

            // Hide to tray on window close instead of quitting.
            let win = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = win.hide();
                }
            });

            // Handle OAuth deep-link callbacks: remnus://auth?token=<jwt>
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    handle_deep_link_url(&handle, &url);
                }
            });

            // The page announces it listens for `desktop-open-workspace`; hand it whatever
            // `remnus://open` link arrived before that.
            let ready_handle = app.handle().clone();
            app.listen_any("desktop-open-ready", move |_| {
                let pending = {
                    let state = ready_handle.state::<DesktopOpen>();
                    let Ok(mut s) = state.inner.lock() else { return };
                    s.web_ready = true;
                    s.pending.take()
                };
                if let Some(id) = pending {
                    let _ = ready_handle.emit_to("main", OPEN_EVENT, serde_json::json!({ "workspaceId": id }));
                }
            });

            // Started by a `remnus://open` link (Windows/Linux): the plugin read it from argv
            // before the handler above existed, so pick it up here. Only `open` — the sign-in
            // link keeps its existing behaviour.
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    if url.scheme() == "remnus" && url.host_str() == Some("open") {
                        handle_open_link(app.handle(), &url);
                    }
                }
            }

            // Check for updates in the background after a short delay.
            // Emits "update-available" with { version, body } when an update is found.
            #[cfg(not(debug_assertions))]
            {
                let update_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    if let Ok(updater) = update_handle.updater() {
                        if let Ok(Some(update)) = updater.check().await {
                            let version = update.version.clone();
                            let body = update.body.clone().unwrap_or_default();
                            let _ = update_handle.emit_to(
                                "main",
                                "update-available",
                                serde_json::json!({ "version": version, "body": body }),
                            );
                        }
                    }
                });
            }

            // The widgets saved last time come back where they were.
            widgets::open_all(app.handle());
            widgets::watch(app.handle());

            let quit = MenuItem::with_id(app, "quit", "Quit Remnus", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "show", "Show Window", true, None::<&str>)?;
            let new_widget = MenuItem::with_id(app, "new_widget", "New Widget", true, None::<&str>)?;
            let show_widgets = MenuItem::with_id(app, "show_widgets", "Show Widgets", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&show, &new_widget, &show_widgets, &separator, &quit])?;

            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Remnus")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => app.exit(0),
                    "show" => focus_main_window(app),
                    "new_widget" => {
                        let _ = widgets::create(app, String::new(), String::new());
                    }
                    "show_widgets" => widgets::open_all(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        ..
                    } = event
                    {
                        focus_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            quit_app,
            get_download_dir,
            pick_download_dir,
            reset_download_dir,
            reveal_download,
            detect_installed_agents,
            write_agent_config,
            run_claude_connect,
            install_remnus_skill,
            widgets::widget_list,
            widgets::widget_get,
            widgets::widget_create,
            widgets::widget_update,
            widgets::widget_remove,
            widgets::widget_show,
            widgets::widget_open_in_main,
            widgets::autostart_get,
            widgets::autostart_set
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application")
}
