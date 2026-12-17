//! Desktop widgets: small frameless windows that each show one thing from Remnus — a
//! database view (a calendar, a table, a board…), a page or a dashboard — and stay where
//! the user put them: per arrangement of monitors, so a widget goes back to its own place
//! on each screen setup (another monitor, another resolution, another scale), and on one it
//! was never put on it keeps its distance to the nearest screen edges.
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
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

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
/// How many monitor arrangements a widget remembers its place in.
const MAX_PLACEMENTS: usize = 8;
/// Wait this long after the last sign of a display change before putting the widgets back.
const RELAYOUT_DELAY: Duration = Duration::from_millis(700);
/// After the widgets are put back, a move is still the system settling its windows (it
/// moves them more than once after a display change): undone, not kept.
const SETTLE: Duration = Duration::from_millis(1500);
/// Putting back is retried this often per arrangement, never more: a window the system
/// keeps moving must not be fought forever.
const MAX_RELAYOUT_PASSES: u8 = 3;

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

/// A rectangle in physical pixels: a window's outer position + inner size, a monitor or its
/// work area.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Bounds {
    fn right(&self) -> i64 {
        self.x as i64 + self.width as i64
    }
    fn bottom(&self) -> i64 {
        self.y as i64 + self.height as i64
    }
    fn overlap(&self, other: &Bounds) -> i64 {
        let w = (self.right().min(other.right()) - (self.x.max(other.x) as i64)).max(0);
        let h = (self.bottom().min(other.bottom()) - (self.y.max(other.y) as i64)).max(0);
        w * h
    }
}

/// A monitor as placing a widget needs it.
#[derive(Clone, Debug)]
struct Display {
    name: String,
    /// The whole screen: what tells one arrangement from another.
    rect: Bounds,
    /// The screen without the taskbar: what a widget is placed in.
    area: Bounds,
    scale: f64,
    primary: bool,
}

/// Where the user put a widget in one arrangement of monitors.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Placement {
    /// The arrangement (`layout_key`).
    layout: String,
    bounds: Bounds,
    /// The monitor it was on — its name, work area and scale carry the place over to an
    /// arrangement the widget was never put in (`carry`).
    monitor: String,
    area: Bounds,
    scale: f64,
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
    /// Its place in each arrangement of monitors it was put in, the most recent first.
    #[serde(default)]
    placements: Vec<Placement>,
    /// Before placements: one place for every screen. Read, used once, never written.
    #[serde(default, skip_serializing)]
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

impl WidgetEntry {
    /// Keep `p` as the widget's place in its arrangement, the most recent one first.
    fn remember(&mut self, p: Placement) {
        self.placements.retain(|q| q.layout != p.layout);
        self.placements.insert(0, p);
        self.placements.truncate(MAX_PLACEMENTS);
        self.bounds = None;
    }
}

#[derive(Default)]
struct LayoutState {
    /// The arrangement of monitors the widgets were last placed for; empty until known.
    key: String,
    /// Until then a move is the system settling the windows, not the user.
    settling_until: Option<Instant>,
    /// Times the widgets were put back for `key`.
    passes: u8,
}

#[derive(Default)]
pub struct WidgetStore {
    file: Mutex<WidgetFile>,
    /// Bumped by every change; a delayed save writes only if it is still the latest.
    save_gen: AtomicU64,
    layout: Mutex<LayoutState>,
    /// Same as `save_gen`, for putting the widgets back after a display change.
    relayout_gen: AtomicU64,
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

/// The monitors there are now, left to right.
fn displays<R: Runtime>(app: &AppHandle<R>) -> Vec<Display> {
    let Ok(monitors) = app.available_monitors() else { return Vec::new() };
    let primary = app.primary_monitor().ok().flatten();
    let mut list: Vec<Display> = monitors
        .iter()
        .map(|m| {
            let (pos, size, area) = (m.position(), m.size(), m.work_area());
            Display {
                name: m.name().cloned().unwrap_or_default(),
                rect: Bounds { x: pos.x, y: pos.y, width: size.width, height: size.height },
                area: Bounds {
                    x: area.position.x,
                    y: area.position.y,
                    width: area.size.width,
                    height: area.size.height,
                },
                scale: m.scale_factor(),
                primary: primary.as_ref().is_some_and(|p| {
                    p.name() == m.name() && p.position().x == pos.x && p.position().y == pos.y
                }),
            }
        })
        .collect();
    list.sort_by_key(|d| (d.rect.x, d.rect.y));
    list
}

/// One arrangement of monitors: where each one is, how big, at what scale. Empty when there
/// is no monitor to go by. The taskbar is not part of it: moving it keeps every place.
fn layout_key(displays: &[Display]) -> String {
    let mut parts: Vec<String> = displays
        .iter()
        .map(|d| {
            let r = d.rect;
            format!("{},{},{}x{}@{}", r.x, r.y, r.width, r.height, (d.scale * 100.0).round() as i64)
        })
        .collect();
    parts.sort();
    parts.join(";")
}

/// The monitor a window is on: the one holding the most of it.
fn display_of<'a>(displays: &'a [Display], b: &Bounds) -> Option<&'a Display> {
    displays
        .iter()
        .map(|d| (d.rect.overlap(b), d))
        .filter(|(o, _)| *o > 0)
        .max_by_key(|(o, _)| *o)
        .map(|(_, d)| d)
}

/// True when the window's top strip (where it is dragged from) is on some monitor: a
/// widget left on a monitor that is gone since would otherwise reopen out of reach.
fn is_reachable(displays: &[Display], b: &Bounds) -> bool {
    let (left, top) = (b.x as i64 + 16, b.y as i64 + 8);
    let right = b.x as i64 + b.width.min(10_000) as i64 - 16;
    displays.iter().any(|d| {
        let a = d.area;
        top >= a.y as i64 && top < a.bottom() && right > a.x as i64 && left < a.right()
    })
}

/// The widget at `b`, kept as its place in the arrangement `key`.
fn placement_in(displays: &[Display], key: &str, b: Bounds) -> Option<Placement> {
    if key.is_empty() {
        return None;
    }
    let d = display_of(displays, &b)?;
    Some(Placement { layout: key.to_string(), bounds: b, monitor: d.name.clone(), area: d.area, scale: d.scale })
}

/// One axis of `carry`: the same distance to the nearer edge, at the new scale, inside the
/// new work area.
fn carry_axis(pos: i32, len: u32, from: (i32, u32), to: (i32, u32), ratio: f64, new_len: i64) -> i32 {
    let scaled = |v: i64| (v as f64 * ratio).round() as i64;
    let before = pos as i64 - from.0 as i64;
    let after = (from.0 as i64 + from.1 as i64) - (pos as i64 + len as i64);
    let (start, end) = (to.0 as i64, to.0 as i64 + to.1 as i64);
    let at = if after < before { end - scaled(after) - new_len } else { start + scaled(before) };
    at.clamp(start, (end - new_len).max(start)) as i32
}

/// A place carried to a monitor (or a screen setup) it was not chosen on: the same size and
/// the same distance to the nearer left/right and top/bottom edge of the work area, in
/// logical pixels — a widget kept under another one at the top right stays there whatever
/// the resolution — and never outside the work area.
fn carry(p: &Placement, to: &Display) -> Bounds {
    let ratio = if p.scale > 0.0 && to.scale > 0.0 { to.scale / p.scale } else { 1.0 };
    let (b, from, area) = (p.bounds, p.area, to.area);
    let width = ((b.width as f64 * ratio).round() as i64).clamp(1, (area.width as i64).max(1));
    let height = ((b.height as f64 * ratio).round() as i64).clamp(1, (area.height as i64).max(1));
    Bounds {
        x: carry_axis(b.x, b.width, (from.x, from.width), (area.x, area.width), ratio, width),
        y: carry_axis(b.y, b.height, (from.y, from.height), (area.y, area.height), ratio, height),
        width: width as u32,
        height: height as u32,
    }
}

/// Where a widget goes in the arrangement `key`: its own place there, or else the place it
/// was last put in, carried to the same monitor (by name) or the primary one.
fn place(placements: &[Placement], displays: &[Display], key: &str) -> Option<Bounds> {
    if let Some(p) = placements.iter().find(|p| p.layout == key) {
        if is_reachable(displays, &p.bounds) {
            return Some(p.bounds);
        }
    }
    let last = placements.first()?;
    let to = displays
        .iter()
        .find(|d| !last.monitor.is_empty() && d.name == last.monitor)
        .or_else(|| displays.iter().find(|d| d.primary))
        .or_else(|| displays.first())?;
    Some(carry(last, to))
}

/// Where a widget goes now: its place, else (a widget saved before places) its one old
/// position if that is on a monitor, else nowhere yet.
fn target_bounds(entry: &WidgetEntry, displays: &[Display], key: &str) -> Option<Bounds> {
    place(&entry.placements, displays, key).or_else(|| entry.bounds.filter(|b| is_reachable(displays, b)))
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

/// Keeps the widgets in place while the app runs.
///
/// When the monitors change (one plugged in or out, another resolution or scale) and the
/// system moved no widget — so no window event said so — the widgets go to their places in
/// the new arrangement. (Elsewhere a display change that moves no window keeps them where
/// they are: monitor queries off the main thread are not safe on macOS.)
///
/// When Explorer restarts, the desktop window is a new one: desktop-mode widgets are
/// pinned to it again, and a widget whose window went away with the old one is opened
/// again. Only on that change, so quitting (which closes every window) never races a
/// reopen; a removed widget has no entry any more and a widget closed with Alt+F4 is only
/// hidden.
pub fn watch<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(not(all(windows, target_pointer_width = "64"))) {
        return;
    }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("widget-watch".into()).spawn(move || {
        let mut last = desktop_pin::desktop();
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let key = layout_key(&displays(&app));
            let moved_on = match store(&app).layout.lock() {
                Ok(l) => !key.is_empty() && !l.key.is_empty() && l.key != key,
                Err(_) => false,
            };
            if moved_on {
                schedule_relayout(&app);
            }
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

    let displays = displays(app);
    let key = layout_key(&displays);
    if let Ok(mut l) = store(app).layout.lock() {
        if l.key.is_empty() {
            l.key = key.clone();
        }
    }
    let bounds = target_bounds(entry, &displays, &key).or_else(|| default_bounds(app, index));
    if let Some(b) = bounds {
        set_bounds(&window, b);
        // A new widget's place (or a widget's one old position) is kept at once: the next
        // start must not cascade it again.
        if entry.placements.is_empty() {
            if let Some(p) = placement_in(&displays, &key, b) {
                if with_entry(app, &entry.id, |e| e.remember(p)).is_some() {
                    schedule_save(app);
                }
            }
        }
    }

    let handle = app.clone();
    let id = entry.id.clone();
    let win = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => remember_bounds(&handle, &id, &win),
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

fn set_bounds<R: Runtime>(window: &WebviewWindow<R>, b: Bounds) {
    // Position first: moving to a monitor of another scale rescales the window.
    let _ = window.set_position(PhysicalPosition::new(b.x, b.y));
    let _ = window.set_size(PhysicalSize::new(b.width, b.height));
}

/// A widget moved or was resized: where it is now becomes its place in the arrangement of
/// monitors there is now. Unless that arrangement just changed — then it was the system
/// that moved it (Windows pushes windows around when a monitor or a resolution changes),
/// and the widget goes back to its place instead.
fn remember_bounds<R: Runtime>(app: &AppHandle<R>, id: &str, win: &WebviewWindow<R>) {
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) else { return };
    // Minimised windows report -32000; never keep that.
    if pos.x <= -30_000 || pos.y <= -30_000 || size.width == 0 || size.height == 0 {
        return;
    }
    let displays = displays(app);
    let key = layout_key(&displays);
    if key.is_empty() {
        return;
    }
    let settled = match store(app).layout.lock() {
        Ok(mut l) => {
            if l.key.is_empty() {
                l.key = key.clone();
            }
            l.key == key && l.settling_until.is_none_or(|t| Instant::now() >= t)
        }
        Err(_) => return,
    };
    if !settled {
        schedule_relayout(app);
        return;
    }
    let bounds = Bounds { x: pos.x, y: pos.y, width: size.width, height: size.height };
    let Some(p) = placement_in(&displays, &key, bounds) else { return };
    if with_entry(app, id, |e| e.remember(p)).is_some() {
        schedule_save(app);
    }
}

/// Put the widgets back soon — a display change moves windows in several steps — on the
/// main thread, where monitors and windows are read everywhere safely.
fn schedule_relayout<R: Runtime>(app: &AppHandle<R>) {
    let gen = store(app).relayout_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(RELAYOUT_DELAY).await;
        if store(&handle).relayout_gen.load(Ordering::SeqCst) == gen {
            let main = handle.clone();
            let _ = handle.run_on_main_thread(move || relayout(&main));
        }
    });
}

/// Every widget (shown or hidden) to its place in the arrangement of monitors there is now.
fn relayout<R: Runtime>(app: &AppHandle<R>) {
    let displays = displays(app);
    let key = layout_key(&displays);
    if key.is_empty() {
        return;
    }
    match store(app).layout.lock() {
        Ok(mut l) => {
            if l.key != key {
                l.key = key.clone();
                l.passes = 0;
            }
            if l.passes >= MAX_RELAYOUT_PASSES {
                return;
            }
            l.passes += 1;
            l.settling_until = Some(Instant::now() + SETTLE);
        }
        Err(_) => return,
    }
    let entries: Vec<WidgetEntry> = match store(app).file.lock() {
        Ok(guard) => guard.widgets.clone(),
        Err(_) => return,
    };
    for entry in &entries {
        let Some(window) = app.get_webview_window(&label_of(&entry.id)) else { continue };
        let Some(b) = target_bounds(entry, &displays, &key) else { continue };
        let now = match (window.outer_position(), window.inner_size()) {
            (Ok(p), Ok(s)) => Some(Bounds { x: p.x, y: p.y, width: s.width, height: s.height }),
            _ => None,
        };
        if now != Some(b) {
            set_bounds(&window, b);
        }
    }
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
        placements: Vec::new(),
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

    fn rect(x: i32, y: i32, width: u32, height: u32) -> Bounds {
        Bounds { x, y, width, height }
    }

    /// A monitor whose taskbar takes `bar` px at the bottom.
    fn display(name: &str, r: Bounds, bar: u32, scale: f64, primary: bool) -> Display {
        Display { name: name.into(), rect: r, area: rect(r.x, r.y, r.width, r.height - bar), scale, primary }
    }

    fn placed(displays: &[Display], b: Bounds) -> Placement {
        placement_in(displays, &layout_key(displays), b).unwrap()
    }

    #[test]
    fn a_place_keeps_its_distance_to_the_nearer_edges() {
        // 2560x1440 at 100%: 512x640 widget 24 px from the right, 560 px from the top.
        let big = [display("\\\\.\\DISPLAY1", rect(0, 0, 2560, 1440), 48, 1.0, true)];
        let p = placed(&big, rect(2560 - 24 - 512, 560, 512, 640));
        // The same place on a 2880x1920 screen at 200%: twice the pixels, same logical gaps.
        // Bottom gap 1392 - 1200 = 192 < top gap 560, so it keeps the bottom one.
        let laptop = display("\\\\.\\DISPLAY1", rect(0, 0, 2880, 1920), 96, 2.0, true);
        let b = carry(&p, &laptop);
        assert_eq!((b.width, b.height), (1024, 1280));
        assert_eq!(b.x as i64 + b.width as i64, 2880 - 48);
        assert_eq!(b.y as i64 + b.height as i64, 1920 - 96 - 384);
        // Top-left stays top-left.
        let p = placed(&big, rect(40, 30, 300, 200));
        let b = carry(&p, &laptop);
        assert_eq!(b, rect(80, 60, 600, 400));
    }

    #[test]
    fn a_carried_place_stays_inside_the_work_area() {
        let big = [display("A", rect(0, 0, 2560, 1440), 40, 1.0, true)];
        let p = placed(&big, rect(1800, 100, 700, 1200));
        let small = display("A", rect(0, 0, 1280, 800), 40, 1.0, true);
        let b = carry(&p, &small);
        assert_eq!((b.width, b.height), (700, 760));
        assert!(b.x >= 0 && b.right() <= 1280, "{b:?}");
        assert!(b.y >= 0 && b.bottom() <= 760, "{b:?}");
        // A second monitor to the left (negative x) is measured from its own edges.
        let left = display("B", rect(-1920, 0, 1920, 1080), 40, 1.0, false);
        let b = carry(&placed(&big, rect(2560 - 20 - 400, 20, 400, 300)), &left);
        assert_eq!(b, rect(-20 - 400, 20, 400, 300));
    }

    #[test]
    fn each_arrangement_keeps_its_own_place() {
        let home = [
            display("L", rect(0, 0, 1920, 1200), 48, 1.5, true),
            display("E", rect(1920, 0, 2560, 1440), 48, 1.0, false),
        ];
        let road = [display("L", rect(0, 0, 1920, 1200), 48, 1.5, true)];
        let mut entry = WidgetEntry {
            id: "w1".into(),
            query: String::new(),
            label: String::new(),
            mode: WidgetMode::Desktop,
            placements: Vec::new(),
            bounds: Some(rect(5, 5, 10, 10)),
            opacity: 100,
        };
        let at_home = rect(1920 + 2000, 600, 500, 600);
        entry.remember(placed(&home, at_home));
        assert!(entry.bounds.is_none());
        // Never put on the laptop alone: carried from the external screen to the primary.
        let carried = place(&entry.placements, &road, &layout_key(&road)).unwrap();
        assert!(carried.x >= 0 && carried.right() <= 1920, "{carried:?}");
        let on_road = rect(100, 100, 600, 700);
        entry.remember(placed(&road, on_road));
        assert_eq!(place(&entry.placements, &road, &layout_key(&road)), Some(on_road));
        assert_eq!(place(&entry.placements, &home, &layout_key(&home)), Some(at_home));
        // Placed again at home: still one place per arrangement, the latest first.
        entry.remember(placed(&home, at_home));
        assert_eq!(entry.placements.len(), 2);
        assert_eq!(entry.placements[0].layout, layout_key(&home));
        for i in 0..20 {
            let d = [display("X", rect(0, 0, 1000 + i, 800), 0, 1.0, true)];
            entry.remember(placed(&d, rect(0, 0, 100, 100)));
        }
        assert_eq!(entry.placements.len(), MAX_PLACEMENTS);
    }

    #[test]
    fn an_arrangement_is_its_screens_not_their_order_or_taskbar() {
        let a = display("A", rect(0, 0, 1920, 1080), 40, 1.0, true);
        let b = display("B", rect(1920, 0, 2560, 1440), 40, 1.25, false);
        let mut b_bar_left = b.clone();
        b_bar_left.area = rect(1980, 0, 2500, 1440);
        assert_eq!(layout_key(&[a.clone(), b.clone()]), layout_key(&[b_bar_left, a.clone()]));
        let mut b_scaled = b.clone();
        b_scaled.scale = 1.5;
        assert_ne!(layout_key(&[a.clone(), b]), layout_key(&[a, b_scaled]));
        assert_eq!(layout_key(&[]), "");
    }

    #[test]
    fn an_old_widget_file_still_reads() {
        let json = r#"{"widgets":[{"id":"w1","query":"db=a&v=b","mode":"top","bounds":{"x":10,"y":20,"width":300,"height":400}}]}"#;
        let file: WidgetFile = serde_json::from_str(json).unwrap();
        let w = &file.widgets[0];
        assert_eq!(w.bounds, Some(rect(10, 20, 300, 400)));
        assert!(w.placements.is_empty());
        assert_eq!(w.opacity, 100);
        let out = serde_json::to_string(&file).unwrap();
        assert!(!out.contains("\"bounds\""), "{out}");
    }
}
