//! Desktop widgets: small frameless windows that each show one thing from Remnus — a
//! database view (a calendar, a table, a board…), a page or a dashboard — and stay where
//! the user put them.
//!
//! The shell owns only the window: its place, its size, whether it sits under every other
//! window ("desktop") or over them ("top"), how solid its background is, and which
//! `/widget/<id>?…` address it loads. The window itself is see-through (Windows, Linux);
//! the page paints its own background at the chosen opacity (`o=` on the address).
//! What the address means — which database, which view — is the page's business: the shell
//! keeps the query string it is given (shape-checked, never interpreted) and a label to
//! list the widget by. Everything lives in `widgets.json` in the app config dir and comes
//! back on the next start; with autostart on, that start is the OS session's, so the
//! widgets are back after a reboot without the main window opening.
//!
//! A widget is removed only on purpose (`widget_remove`, the page's × or settings). Closing
//! its window any other way (Alt+F4) just hides it until the next start or "Show Widgets".

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

use crate::WEBVIEW_BROWSER_ARGS;

#[cfg(debug_assertions)]
const APP_ORIGIN: &str = "http://localhost:3000";
// `www` directly: the bare domain answers every path with a redirect there.
#[cfg(not(debug_assertions))]
const APP_ORIGIN: &str = "https://www.remnus.com";

/// Where a widget window may go: the app, compared by parsed scheme, host and port (a
/// string prefix would also let `https://www.remnus.com.example` or
/// `https://www.remnus.com@example` through — and every https page gets the app's IPC).
#[cfg(debug_assertions)]
const APP_HOSTS: &[(&str, &str, u16)] = &[("http", "localhost", 3000)];
#[cfg(not(debug_assertions))]
const APP_HOSTS: &[(&str, &str, u16)] = &[("https", "www.remnus.com", 443), ("https", "remnus.com", 443)];

fn is_app_url(url: &tauri::Url) -> bool {
    url.username().is_empty()
        && url.password().is_none()
        && APP_HOSTS.iter().any(|&(scheme, host, port)| {
            url.scheme() == scheme && url.host_str() == Some(host) && url.port_or_known_default() == Some(port)
        })
}

/// Window labels are `widget-<id>`; the capability grants `widget-*` the app's commands.
const LABEL_PREFIX: &str = "widget-";
/// Sent to the main window: open this app path there (`widget_open_in_main`).
const OPEN_HREF_EVENT: &str = "desktop-open-href";

/// Default size of a new widget, in logical pixels, and its smallest size.
const DEFAULT_W: f64 = 360.0;
const DEFAULT_H: f64 = 480.0;
const MIN_W: f64 = 240.0;
const MIN_H: f64 = 180.0;
const MARGIN: f64 = 24.0;
const CASCADE: f64 = 32.0;
/// Background opacity in percent; below this the content would float on nothing.
const MIN_OPACITY: u8 = 20;

fn full_opacity() -> u8 {
    100
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum WidgetMode {
    /// Under every other window, like something left on the desktop.
    #[default]
    Desktop,
    /// Over every other window.
    Top,
}

#[derive(Serialize, Deserialize, Clone, Copy)]
struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WidgetEntry {
    id: String,
    /// The page's query string (`db=…&v=…`), empty for a widget that shows nothing yet.
    #[serde(default)]
    query: String,
    /// What the widget shows, by name — for lists only.
    #[serde(default)]
    label: String,
    #[serde(default)]
    mode: WidgetMode,
    /// Outer position + inner size in physical pixels, as the window last reported them.
    #[serde(default)]
    bounds: Option<Bounds>,
    /// How solid the background is, in percent (`MIN_OPACITY..=100`).
    #[serde(default = "full_opacity")]
    opacity: u8,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WidgetFile {
    #[serde(default)]
    widgets: Vec<WidgetEntry>,
    /// Autostart is switched on once, with the first widget (a widget that is gone after a
    /// reboot is not one); after that only the user's own setting counts.
    #[serde(default)]
    autostart_defaulted: bool,
}

#[derive(Default)]
pub struct WidgetStore {
    file: Mutex<WidgetFile>,
    /// Bumped by every change; a delayed save writes only if it is still the latest.
    save_gen: AtomicU64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WidgetInfo {
    id: String,
    query: String,
    label: String,
    mode: WidgetMode,
    opacity: u8,
}

impl From<&WidgetEntry> for WidgetInfo {
    fn from(e: &WidgetEntry) -> Self {
        WidgetInfo { id: e.id.clone(), query: e.query.clone(), label: e.label.clone(), mode: e.mode, opacity: e.opacity }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetCreated {
    id: String,
    /// True when this widget switched autostart on (the first one does, once).
    autostart_enabled: bool,
}

// ── shape checks: everything below arrives from a web page ──────────────────

fn is_widget_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `db=<id>&v=<id>`, `page=<id>`, `dashboard=<id>` or empty: ids and the joints, nothing else.
fn is_widget_query(q: &str) -> bool {
    q.len() <= 300 && q.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'=' | b'&'))
}

/// An app path the main window may open: `/page/<id>`, `/db/<id>[/<id>][?v=<id>]`, …
/// The main window checks it again before navigating.
fn is_app_href(href: &str) -> bool {
    href.starts_with('/')
        && !href.starts_with("//")
        && href.len() <= 300
        && href.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'?' | b'=' | b'&'))
}

fn clean_label(label: &str) -> String {
    label.chars().filter(|c| !c.is_control()).take(200).collect()
}

fn new_widget_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("w{:x}{:x}", nanos, n)
}

fn label_of(id: &str) -> String {
    format!("{LABEL_PREFIX}{id}")
}

fn url_of(entry: &WidgetEntry) -> String {
    let mut params: Vec<String> = Vec::new();
    if !entry.query.is_empty() {
        params.push(entry.query.clone());
    }
    if entry.opacity < 100 {
        params.push(format!("o={}", entry.opacity));
    }
    if params.is_empty() {
        format!("{APP_ORIGIN}/widget/{}", entry.id)
    } else {
        format!("{APP_ORIGIN}/widget/{}?{}", entry.id, params.join("&"))
    }
}

// ── persistence ─────────────────────────────────────────────────────────────

fn store<R: Runtime>(app: &AppHandle<R>) -> &WidgetStore {
    app.state::<WidgetStore>().inner()
}

fn store_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("widgets.json"))
}

/// Read `widgets.json` into the store. A missing or unreadable file is an empty list.
pub fn load<R: Runtime>(app: &AppHandle<R>) {
    let Some(path) = store_path(app) else { return };
    let Ok(text) = fs::read_to_string(&path) else { return };
    let Ok(mut file) = serde_json::from_str::<WidgetFile>(&text) else { return };
    file.widgets.retain(|w| is_widget_id(&w.id) && is_widget_query(&w.query));
    if let Ok(mut guard) = store(app).file.lock() {
        *guard = file;
    }
}

fn write_now<R: Runtime>(app: &AppHandle<R>) {
    let Some(path) = store_path(app) else { return };
    let json = {
        let Ok(guard) = store(app).file.lock() else { return };
        match serde_json::to_string_pretty(&*guard) {
            Ok(j) => j,
            Err(_) => return,
        }
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    // Write beside it, then swap: a crash mid-write never leaves half a file.
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json.as_bytes()).is_ok() {
        let _ = fs::rename(&tmp, &path);
    }
}

/// Save soon — moving or resizing a window reports dozens of steps; only the last is written.
fn schedule_save<R: Runtime>(app: &AppHandle<R>) {
    let gen = store(app).save_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        if store(&handle).save_gen.load(Ordering::SeqCst) == gen {
            write_now(&handle);
        }
    });
}

fn with_entry<R: Runtime, T>(app: &AppHandle<R>, id: &str, f: impl FnOnce(&mut WidgetEntry) -> T) -> Option<T> {
    let mut guard = store(app).file.lock().ok()?;
    guard.widgets.iter_mut().find(|w| w.id == id).map(f)
}

// ── windows ─────────────────────────────────────────────────────────────────

/// True when the window's top strip (where it is dragged from) is on some monitor: a
/// widget left on a monitor that is gone since would otherwise reopen out of reach.
fn is_reachable<R: Runtime>(app: &AppHandle<R>, b: &Bounds) -> bool {
    let Ok(monitors) = app.available_monitors() else { return false };
    let (left, top) = (b.x + 16, b.y + 8);
    let right = b.x + b.width.min(10_000) as i32 - 16;
    monitors.iter().any(|m| {
        let area = m.work_area();
        let (mx, my) = (area.position.x, area.position.y);
        let (mw, mh) = (area.size.width as i32, area.size.height as i32);
        top >= my && top < my + mh && right > mx && left < mx + mw
    })
}

/// A new widget's place: the primary monitor's top-right corner, each next one a step
/// down and to the left so they never open exactly on top of each other.
fn default_bounds<R: Runtime>(app: &AppHandle<R>, index: usize) -> Option<Bounds> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let width = (DEFAULT_W * scale).round() as u32;
    let height = (DEFAULT_H * scale).round() as u32;
    let step = (CASCADE * scale).round() as i32 * (index % 8) as i32;
    let margin = (MARGIN * scale).round() as i32;
    let x = area.position.x + area.size.width as i32 - width as i32 - margin - step;
    let y = area.position.y + margin + step;
    Some(Bounds { x, y, width, height })
}

/// "Show desktop" (Win+D, the taskbar corner) covers every window it cannot minimize with
/// the desktop — a widget too, unless the desktop owns it: a window owned by the shell's
/// desktop window (`Progman`) stays, like something pinned to the wallpaper. Measured on
/// Windows 11 (26300): unowned → hidden by Win+D, owned by Progman → still there.
///
/// An owned window always sits above its owner and never shows in Alt+Tab. The owner lives
/// in Explorer, so when Explorer restarts the desktop window is a new one (and the old one
/// may take its owned windows with it): `watch` re-pins and reopens.
#[cfg(all(windows, target_pointer_width = "64"))]
mod desktop_pin {
    use std::ffi::c_void;

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> *mut c_void;
        fn SetWindowLongPtrW(hwnd: *mut c_void, index: i32, value: isize) -> isize;
    }
    const GWLP_HWNDPARENT: i32 = -8;

    /// The desktop window ("Program Manager"), 0 when Explorer is not running.
    pub fn desktop() -> isize {
        let class: Vec<u16> = "Progman".encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: a NUL-terminated class name and a null title, as FindWindowW expects.
        unsafe { FindWindowW(class.as_ptr(), std::ptr::null()) as isize }
    }

    /// Make the desktop the window's owner (`pin`) or give it none.
    pub fn set<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, pin: bool) {
        let Ok(hwnd) = window.hwnd() else { return };
        let owner = if pin { desktop() } else { 0 };
        if pin && owner == 0 {
            return;
        }
        // SAFETY: our own top-level window; GWLP_HWNDPARENT sets its owner.
        unsafe {
            SetWindowLongPtrW(hwnd.0, GWLP_HWNDPARENT, owner);
        }
    }
}

#[cfg(not(all(windows, target_pointer_width = "64")))]
mod desktop_pin {
    pub fn desktop() -> isize {
        0
    }
    pub fn set<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>, _pin: bool) {}
}

fn apply_mode<R: Runtime>(window: &WebviewWindow<R>, mode: WidgetMode) {
    // Off first, then on: Windows keeps one z-order band per window.
    match mode {
        WidgetMode::Desktop => {
            desktop_pin::set(window, true);
            let _ = window.set_always_on_top(false);
            let _ = window.set_always_on_bottom(true);
        }
        WidgetMode::Top => {
            desktop_pin::set(window, false);
            let _ = window.set_always_on_bottom(false);
            let _ = window.set_always_on_top(true);
        }
    }
}

/// Keeps the widgets on the desktop while the app runs: when Explorer restarts, the
/// desktop window is a new one — desktop-mode widgets are pinned to it again, and a widget
/// whose window went away with the old one is opened again. Only on that change, so
/// quitting (which closes every window) never races a reopen; a removed widget has no
/// entry any more and a widget closed with Alt+F4 is only hidden.
pub fn watch<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(not(all(windows, target_pointer_width = "64"))) {
        return;
    }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("widget-watch".into()).spawn(move || {
        let mut last = desktop_pin::desktop();
        loop {
            std::thread::sleep(Duration::from_secs(3));
            let now = desktop_pin::desktop();
            if now == 0 || now == last {
                continue;
            }
            last = now;
            let entries: Vec<WidgetEntry> = match store(&app).file.lock() {
                Ok(guard) => guard.widgets.clone(),
                Err(_) => continue,
            };
            for (index, entry) in entries.iter().enumerate() {
                match app.get_webview_window(&label_of(&entry.id)) {
                    Some(window) => {
                        if entry.mode == WidgetMode::Desktop {
                            let _ = app.run_on_main_thread(move || desktop_pin::set(&window, true));
                        }
                    }
                    None => {
                        let _ = open_window(&app, entry, index, false);
                    }
                }
            }
        }
    });
}

/// Open the widget's window, or bring back the one already open.
fn open_window<R: Runtime>(app: &AppHandle<R>, entry: &WidgetEntry, index: usize, focus: bool) -> tauri::Result<()> {
    let label = label_of(&entry.id);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.show();
        if focus {
            let _ = window.set_focus();
        }
        return Ok(());
    }

    let url = match url_of(entry).parse() {
        Ok(u) => u,
        Err(_) => return Ok(()),
    };
    let nav_handle = app.clone();
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title("Remnus")
        .inner_size(DEFAULT_W, DEFAULT_H)
        .min_inner_size(MIN_W, MIN_H)
        .decorations(false)
        .resizable(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_bottom(entry.mode == WidgetMode::Desktop)
        .always_on_top(entry.mode == WidgetMode::Top)
        .visible(false)
        .focused(focus)
        // Same reason as the main window: calendar/board cards are dragged with HTML5 events.
        .disable_drag_drop_handler()
        // Every webview of one WebView2 profile must be created with the same arguments.
        .additional_browser_args(WEBVIEW_BROWSER_ARGS);
    // See-through, so the page can choose how much of the desktop shows behind it; the
    // system shadow would draw a box around the clear part. macOS would need the private
    // API for a transparent window, so there a widget stays solid, with its shadow.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(true).shadow(false);
    #[cfg(target_os = "macos")]
    let builder = builder.shadow(true);
    let window = builder
        // A widget only ever shows the app. A link out of it opens in the browser.
        .on_navigation(move |url| {
            if is_app_url(url) {
                return true;
            }
            if matches!(url.scheme(), "http" | "https") {
                let _ = nav_handle.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .build()?;

    let bounds = entry
        .bounds
        .filter(|b| is_reachable(app, b))
        .or_else(|| default_bounds(app, index));
    if let Some(b) = bounds {
        // Position first: moving to a monitor of another scale rescales the window.
        let _ = window.set_position(PhysicalPosition::new(b.x, b.y));
        let _ = window.set_size(PhysicalSize::new(b.width, b.height));
        // A new widget's place is kept at once: the next start must not cascade it again.
        if entry.bounds.is_none() {
            let id = entry.id.clone();
            if with_entry(app, &id, |e| e.bounds = Some(b)).is_some() {
                schedule_save(app);
            }
        }
    }

    let handle = app.clone();
    let id = entry.id.clone();
    let win = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(pos) => {
            // Minimised windows report -32000; never keep that.
            if pos.x <= -30_000 || pos.y <= -30_000 {
                return;
            }
            let size = win.inner_size().map(|s| (s.width, s.height)).unwrap_or((0, 0));
            let changed = with_entry(&handle, &id, |e| {
                let b = e.bounds.get_or_insert(Bounds { x: pos.x, y: pos.y, width: size.0, height: size.1 });
                b.x = pos.x;
                b.y = pos.y;
            });
            if changed.is_some() {
                schedule_save(&handle);
            }
        }
        WindowEvent::Resized(size) => {
            if size.width == 0 || size.height == 0 {
                return;
            }
            let pos = win.outer_position().map(|p| (p.x, p.y)).unwrap_or((0, 0));
            let changed = with_entry(&handle, &id, |e| {
                let b = e.bounds.get_or_insert(Bounds { x: pos.0, y: pos.1, width: size.width, height: size.height });
                b.width = size.width;
                b.height = size.height;
            });
            if changed.is_some() {
                schedule_save(&handle);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = win.hide();
        }
        _ => {}
    });

    apply_mode(&window, entry.mode);
    window.show()?;
    if focus {
        let _ = window.set_focus();
    }
    Ok(())
}

/// Bring back every saved widget (app start, "Show Widgets").
pub fn open_all<R: Runtime>(app: &AppHandle<R>) {
    let entries: Vec<WidgetEntry> = match store(app).file.lock() {
        Ok(guard) => guard.widgets.clone(),
        Err(_) => return,
    };
    for (index, entry) in entries.iter().enumerate() {
        let _ = open_window(app, entry, index, false);
    }
}

/// Add a widget and open it. `query` empty: it opens on its "what to show" settings.
pub fn create<R: Runtime>(app: &AppHandle<R>, query: String, label: String) -> Result<WidgetCreated, String> {
    if !is_widget_query(&query) {
        return Err("invalid widget content".into());
    }
    let entry = WidgetEntry {
        id: new_widget_id(),
        query,
        label: clean_label(&label),
        mode: WidgetMode::Desktop,
        bounds: None,
        opacity: full_opacity(),
    };
    let (index, turn_on_autostart) = {
        let mut guard = store(app).file.lock().map_err(|e| e.to_string())?;
        let index = guard.widgets.len();
        guard.widgets.push(entry.clone());
        let first_time = !guard.autostart_defaulted;
        guard.autostart_defaulted = true;
        (index, first_time)
    };
    write_now(app);

    let autostart_enabled = turn_on_autostart
        && !app.autolaunch().is_enabled().unwrap_or(false)
        && app.autolaunch().enable().is_ok();

    open_window(app, &entry, index, true).map_err(|e| e.to_string())?;
    Ok(WidgetCreated { id: entry.id, autostart_enabled })
}

// ── commands (granted by permissions/app-commands.toml → allow-widgets) ─────

#[tauri::command]
pub fn widget_list(app: AppHandle) -> Vec<WidgetInfo> {
    match store(&app).file.lock() {
        Ok(guard) => guard.widgets.iter().map(WidgetInfo::from).collect(),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
pub fn widget_get(app: AppHandle, id: String) -> Option<WidgetInfo> {
    let guard = store(&app).file.lock().ok()?;
    guard.widgets.iter().find(|w| w.id == id).map(WidgetInfo::from)
}

// Async: creating a WebView2 window from a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn widget_create(app: AppHandle, query: Option<String>, label: Option<String>) -> Result<WidgetCreated, String> {
    create(&app, query.unwrap_or_default(), label.unwrap_or_default())
}

/// Change what a widget shows, its label, its mode or its opacity. Each field is optional.
#[tauri::command]
pub fn widget_update(
    app: AppHandle,
    id: String,
    query: Option<String>,
    label: Option<String>,
    mode: Option<WidgetMode>,
    opacity: Option<u8>,
) -> Result<(), String> {
    if let Some(q) = &query {
        if !is_widget_query(q) {
            return Err("invalid widget content".into());
        }
    }
    let found = with_entry(&app, &id, |e| {
        if let Some(q) = query {
            e.query = q;
        }
        if let Some(l) = label {
            e.label = clean_label(&l);
        }
        if let Some(m) = mode {
            e.mode = m;
        }
        if let Some(o) = opacity {
            e.opacity = o.clamp(MIN_OPACITY, 100);
        }
        e.mode
    });
    let Some(mode) = found else { return Err("no such widget".into()) };
    if let Some(window) = app.get_webview_window(&label_of(&id)) {
        apply_mode(&window, mode);
    }
    write_now(&app);
    Ok(())
}

#[tauri::command]
pub async fn widget_remove(app: AppHandle, id: String) -> Result<(), String> {
    {
        let mut guard = store(&app).file.lock().map_err(|e| e.to_string())?;
        guard.widgets.retain(|w| w.id != id);
    }
    write_now(&app);
    if let Some(window) = app.get_webview_window(&label_of(&id)) {
        let _ = window.destroy();
    }
    Ok(())
}

/// Show one widget (`id`) or all of them, opening any whose window is not there.
#[tauri::command]
pub async fn widget_show(app: AppHandle, id: Option<String>) -> Result<(), String> {
    let entries: Vec<WidgetEntry> = {
        let guard = store(&app).file.lock().map_err(|e| e.to_string())?;
        guard.widgets.clone()
    };
    for (index, entry) in entries.iter().enumerate() {
        if id.as_deref().is_none_or(|want| want == entry.id) {
            open_window(&app, entry, index, id.is_some()).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Bring the main window forward and, with `href`, open that app path in it.
#[tauri::command]
pub fn widget_open_in_main(app: AppHandle, href: Option<String>) -> Result<(), String> {
    if let Some(h) = &href {
        if !is_app_href(h) {
            return Err("invalid path".into());
        }
    }
    crate::focus_main_window(&app);
    if let Some(h) = href {
        let _ = app.emit_to("main", OPEN_HREF_EVENT, serde_json::json!({ "href": h }));
    }
    Ok(())
}

#[tauri::command]
pub fn autostart_get(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
pub fn autostart_set(app: AppHandle, enabled: bool) -> Result<(), String> {
    let manager = app.autolaunch();
    let result = if enabled { manager.enable() } else { manager.disable() };
    result.map_err(|e| e.to_string())?;
    // The user has decided: a later first widget must not switch it back on.
    if let Ok(mut guard) = store(&app).file.lock() {
        guard.autostart_defaulted = true;
    }
    write_now(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> tauri::Url {
        s.parse().unwrap()
    }

    #[test]
    fn only_the_app_is_an_app_url() {
        let (scheme, host, port) = APP_HOSTS[0];
        let origin = format!("{scheme}://{host}:{port}");
        assert!(is_app_url(&url(&format!("{origin}/widget/w1?db=a&v=b&o=60"))));
        assert!(is_app_url(&url(&format!("{APP_ORIGIN}/page/x"))));
        for bad in [
            format!("{scheme}://{host}.example.com/widget/w1"),
            format!("{scheme}://{host}@example.com/widget/w1"),
            format!("{scheme}://user:pw@{host}:{port}/widget/w1"),
            format!("{scheme}://{host}:{}/widget/w1", port + 1),
            format!("{}://{host}:{port}/", if scheme == "https" { "http" } else { "https" }),
            "https://example.com/".to_string(),
            "file:///C:/Windows/win.ini".to_string(),
        ] {
            assert!(!is_app_url(&url(&bad)), "{bad}");
        }
    }

    #[test]
    fn shapes() {
        assert!(is_widget_id("w18f1c375a70d4a040"));
        assert!(!is_widget_id("../x"));
        assert!(is_widget_query("db=a-1&v=b_2"));
        assert!(!is_widget_query("db=a#x"));
        assert!(is_app_href("/db/a?v=b"));
        assert!(!is_app_href("//evil.com"));
        assert!(!is_app_href("https://evil.com"));
    }
}
