// OwnClips desktop app backend: runs the auto recorder in a background
// thread (reporting to the UI and the tray icon through events) and exposes
// the recordings, clips, settings, killfeed calibration and app updates to
// the web frontend. Closing the window keeps it running in the tray.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::Cursor;
use std::os::windows::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use base64::Engine as _;
use ownclips::clip;
use ownclips::config::{self, Config, RegionPct};
use ownclips::recorder::Target;
use ownclips::session::{AutoRecorder, EventKind, MatchInfo, Notice};
use serde::Serialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent, Wry};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_global_shortcut::{GlobalShortcutExt as _, ShortcutState};
use tauri_plugin_updater::UpdaterExt as _;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Whether the interface language (a setting, saved by the UI) is English.
fn english() -> bool {
    config::load().is_ok_and(|c| c.language == "en")
}

/// The text in the interface language: Traditional Chinese or English.
fn tr(zh: &str, en: &str) -> String {
    if english() { en } else { zh }.to_string()
}

// ---------- background auto recorder ----------

#[derive(Serialize, Clone, Default)]
struct RecorderStatus {
    /// "waiting" | "recording"
    state: String,
    /// The recording was started by hand and ends the same way.
    manual: bool,
    map: Option<String>,
    mode: Option<String>,
    video: Option<String>,
    /// Unix ms when the current recording started.
    started_at: Option<i64>,
    kills: u32,
    deaths: u32,
    assists: u32,
    last_error: Option<String>,
}

#[derive(Serialize, Clone)]
struct Toast {
    kind: String,
    message: String,
}

/// What the UI asks of the auto recorder, which lives on its own thread.
enum Request {
    StartManual { target: Target },
    StopManual,
}

struct Background {
    status: Arc<Mutex<RecorderStatus>>,
    stop: Arc<AtomicBool>,
    requests: Sender<Request>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

fn start_background(app: AppHandle) -> Background {
    let status = Arc::new(Mutex::new(RecorderStatus { state: "waiting".into(), ..Default::default() }));
    let stop = Arc::new(AtomicBool::new(false));
    let (requests, incoming) = mpsc::channel();
    let (status2, stop2) = (status.clone(), stop.clone());
    let thread = thread::spawn(move || {
        let mut auto = match AutoRecorder::new() {
            Ok(a) => a,
            Err(e) => {
                status2.lock().unwrap().last_error = Some(format!("{e:#}"));
                let _ = app.emit("recorder-status", status2.lock().unwrap().clone());
                return;
            }
        };
        loop {
            let stopping = stop2.load(Ordering::Relaxed);
            let notices = if stopping { auto.shutdown() } else { auto.tick() };
            for n in notices {
                apply_notice(&app, &status2, n);
            }
            if stopping {
                return;
            }
            sync_idle(&app, &status2, auto.is_recording());
            // A request ends the wait early, so buttons respond right away.
            let wait = Duration::from_millis(if auto.is_recording() { 150 } else { 1000 });
            if let Ok(request) = incoming.recv_timeout(wait) {
                let notices = match request {
                    Request::StartManual { target } => auto.start_manual(target),
                    Request::StopManual => auto.stop_manual(),
                };
                for n in notices {
                    apply_notice(&app, &status2, n);
                }
                sync_idle(&app, &status2, auto.is_recording());
            }
        }
    });
    Background { status, stop, requests, thread: Mutex::new(Some(thread)) }
}

/// A recording can end without a notice saying so (discarded as a false
/// start, or failing to stop): don't keep showing it as recording.
fn sync_idle(app: &AppHandle, status: &Mutex<RecorderStatus>, recording: bool) {
    let current = {
        let mut s = status.lock().unwrap();
        if recording || s.state != "recording" {
            return;
        }
        *s = RecorderStatus { state: "waiting".into(), ..Default::default() };
        s.clone()
    };
    update_tray(app, &current);
    let _ = app.emit("recorder-status", current);
}

/// Stops the auto recorder, finishing a recording in progress so the file
/// stays playable.
fn stop_background(app: &AppHandle) {
    let bg = app.state::<Background>();
    bg.stop.store(true, Ordering::Relaxed);
    let thread = bg.thread.lock().unwrap().take();
    if let Some(t) = thread {
        let _ = t.join();
    }
}

fn apply_notice(app: &AppHandle, status: &Mutex<RecorderStatus>, notice: Notice) {
    let toast = {
        let mut s = status.lock().unwrap();
        match notice {
            Notice::Started { video, map, mode, manual } => {
                *s = RecorderStatus {
                    state: "recording".into(),
                    manual,
                    map: Some(map.clone()),
                    mode: Some(mode.clone()),
                    video: Some(video.to_string_lossy().into_owned()),
                    started_at: Some(now_ms()),
                    ..Default::default()
                };
                let en = english();
                let message = if mode == ownclips::session::GAME_MODE {
                    if en { format!("Game detected, recording · {map}") } else { format!("偵測到遊戲,錄影中 · {map}") }
                } else if manual {
                    if en { format!("Recording · {map}") } else { format!("錄影中 · {map}") }
                } else if en {
                    format!("Match started, recording · {mode} · {map}")
                } else {
                    format!("對局開始,錄影中 · {mode} · {map}")
                };
                Some(Toast { kind: "start".into(), message })
            }
            Notice::Event { kind, .. } => {
                match kind {
                    EventKind::Kill => s.kills += 1,
                    EventKind::Death => s.deaths += 1,
                    EventKind::Assist => s.assists += 1,
                }
                None
            }
            Notice::Processing { .. } => {
                *s = RecorderStatus { state: "waiting".into(), ..Default::default() };
                let _ = app.emit("library-changed", ());
                Some(Toast { kind: "info".into(), message: tr("錄影結束,正在合成錄影檔…", "Recording ended, finishing the file…") })
            }
            Notice::Recovered { video } => {
                let _ = app.emit("library-changed", ());
                let name = video.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                Some(Toast { kind: "success".into(), message: if english() { format!("Recovered the unfinished recording {name}") } else { format!("已救回上次未完成的錄影 {name}") } })
            }
            // Muxing finishes in the background: the next recording may
            // already be running, so this must not touch the status.
            Notice::Stopped { .. } => {
                let _ = app.emit("library-changed", ());
                Some(Toast { kind: "stop".into(), message: tr("錄影已存檔", "Recording saved") })
            }
            Notice::Cleaned { deleted, freed } => {
                let _ = app.emit("library-changed", ());
                let gb = freed as f64 / ownclips::storage::GB as f64;
                Some(Toast { kind: "info".into(), message: if english() { format!("Over the storage limit; deleted the oldest {deleted} recordings ({gb:.1} GB)") } else { format!("超過容量上限,已刪除最舊的 {deleted} 場錄影({gb:.1} GB)") } })
            }
            Notice::Skipped { reason } => Some(Toast { kind: "info".into(), message: reason }),
            Notice::Error(e) => {
                s.last_error = Some(e.clone());
                Some(Toast { kind: "error".into(), message: e })
            }
        }
    };
    let current = status.lock().unwrap().clone();
    update_tray(app, &current);
    let _ = app.emit("recorder-status", current);
    if let Some(t) = toast {
        let _ = app.emit("toast", t);
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------- tray ----------

/// Passed by the Windows autostart entry: start hidden in the tray.
const BACKGROUND_ARG: &str = "--background";

struct Tray {
    icon: TrayIcon,
    status_item: MenuItem<Wry>,
    open_item: MenuItem<Wry>,
    folder_item: MenuItem<Wry>,
    quit_item: MenuItem<Wry>,
    idle: Image<'static>,
    recording: Image<'static>,
}

/// The app icon, and the same icon with a red dot for "recording".
fn tray_images() -> (Image<'static>, Image<'static>) {
    let idle = image::load_from_memory(include_bytes!("../icons/32x32.png")).expect("bundled icon").into_rgba8();
    let mut rec = idle.clone();
    let (w, h) = rec.dimensions();
    let r = w as f32 * 0.22;
    let (cx, cy) = (w as f32 - r - 1.0, h as f32 - r - 1.0);
    for (x, y, p) in rec.enumerate_pixels_mut() {
        let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
        if d <= r {
            *p = image::Rgba([239, 68, 68, 255]);
        } else if d <= r + 1.5 {
            *p = image::Rgba([255, 255, 255, 255]);
        }
    }
    let to_image = |img: image::RgbaImage| Image::new_owned(img.into_raw(), w, h);
    (to_image(idle), to_image(rec))
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<Tray> {
    let (idle, recording) = tray_images();
    let status_item = MenuItem::with_id(app, "status", tr("等待對局中", "Waiting for a match"), false, None::<&str>)?;
    let open_item = MenuItem::with_id(app, "open", tr("開啟 OwnClips", "Open OwnClips"), true, None::<&str>)?;
    let folder_item = MenuItem::with_id(app, "folder", tr("開啟錄影資料夾", "Open recordings folder"), true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", tr("結束 OwnClips", "Quit OwnClips"), true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &PredefinedMenuItem::separator(app)?,
            &open_item,
            &folder_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;
    let icon = TrayIconBuilder::with_id("main")
        .icon(idle.clone())
        .tooltip(format!("OwnClips · {}", tr("等待對局中", "Waiting for a match")))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "folder" => {
                if let Ok(dir) = config::load().and_then(|c| c.recordings_dir()) {
                    let _ = fs::create_dir_all(&dir);
                    let _ = open_path(dir.to_string_lossy().into_owned());
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(Tray { icon, status_item, open_item, folder_item, quit_item, idle, recording })
}

fn update_tray(app: &AppHandle, s: &RecorderStatus) {
    let Some(tray) = app.try_state::<Tray>() else { return };
    let recording = s.state == "recording";
    let recording_label = tr("錄影中", "Recording");
    let text = if recording && s.manual {
        format!("{recording_label} · {}", s.map.as_deref().unwrap_or("?"))
    } else if recording {
        format!(
            "{recording_label} · {} · {}  {}/{}/{}",
            s.mode.as_deref().unwrap_or("?"),
            s.map.as_deref().unwrap_or("?"),
            s.kills,
            s.deaths,
            s.assists
        )
    } else {
        tr("等待對局中", "Waiting for a match")
    };
    let _ = tray.open_item.set_text(tr("開啟 OwnClips", "Open OwnClips"));
    let _ = tray.folder_item.set_text(tr("開啟錄影資料夾", "Open recordings folder"));
    let _ = tray.quit_item.set_text(tr("結束 OwnClips", "Quit OwnClips"));
    let _ = tray.status_item.set_text(&text);
    let _ = tray.icon.set_tooltip(Some(format!("OwnClips · {text}")));
    let _ = tray.icon.set_icon(Some(if recording { tray.recording.clone() } else { tray.idle.clone() }));
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> CmdResult<bool> {
    app.autolaunch().is_enabled().map_err(err)
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> CmdResult<()> {
    let launcher = app.autolaunch();
    if enabled { launcher.enable() } else { launcher.disable() }.map_err(err)
}

#[tauri::command]
fn get_status(bg: State<Background>) -> RecorderStatus {
    bg.status.lock().unwrap().clone()
}

// ---------- manual recording ----------

#[tauri::command]
async fn list_windows() -> CmdResult<Vec<ownclips::capture::WindowInfo>> {
    tauri::async_runtime::spawn_blocking(|| ownclips::capture::list_windows().map_err(err)).await.map_err(err)?
}

#[tauri::command]
async fn list_monitors() -> CmdResult<Vec<ownclips::capture::MonitorInfo>> {
    tauri::async_runtime::spawn_blocking(|| ownclips::capture::list_monitors().map_err(err)).await.map_err(err)?
}

#[tauri::command]
async fn list_microphones() -> CmdResult<Vec<ownclips::audio::AudioDevice>> {
    tauri::async_runtime::spawn_blocking(|| ownclips::audio::list_microphones().map_err(err)).await.map_err(err)?
}

/// Records a window or a whole screen. Results arrive like those of
/// automatic recordings: "recorder-status" and "toast" events.
#[tauri::command]
fn start_manual_recording(bg: State<Background>, target: Target) -> CmdResult<()> {
    bg.requests.send(Request::StartManual { target }).map_err(err)
}

#[tauri::command]
fn stop_manual_recording(bg: State<Background>) -> CmdResult<()> {
    bg.requests.send(Request::StopManual).map_err(err)
}

/// A small image of a window for the picker; None if it can't be captured.
#[tauri::command]
async fn window_preview(hwnd: usize) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let img = ownclips::capture::window_thumbnail(hwnd, 400).ok()?;
        jpeg_data_url(&img, 75).ok()
    })
    .await
    .ok()
    .flatten()
}

/// A small image of a screen for the picker; None if it can't be captured.
#[tauri::command]
async fn monitor_preview(hmonitor: usize) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let img = ownclips::capture::monitor_thumbnail(hmonitor, 400).ok()?;
        jpeg_data_url(&img, 75).ok()
    })
    .await
    .ok()
    .flatten()
}

fn jpeg_data_url(img: &image::RgbImage, quality: u8) -> Result<String, String> {
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut Cursor::new(&mut jpeg), quality)
        .encode_image(img)
        .map_err(err)?;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg)))
}

/// The hotkey: stops a manual recording, otherwise records the window in
/// front, so it works from inside a fullscreen game.
fn toggle_manual(app: &AppHandle) {
    let bg = app.state::<Background>();
    let manual = {
        let s = bg.status.lock().unwrap();
        s.state == "recording" && s.manual
    };
    let request = if manual {
        Request::StopManual
    } else if let Some(w) = ownclips::capture::foreground_window() {
        Request::StartManual { target: Target::Window(w.hwnd) }
    } else {
        let message = tr("這個視窗不能錄影,切到要錄的視窗再按快捷鍵", "This window cannot be recorded; switch to the window you want and press the shortcut again");
        let _ = app.emit("toast", Toast { kind: "error".into(), message });
        return;
    };
    let _ = bg.requests.send(request);
}

fn apply_hotkey(app: &AppHandle, hotkey: Option<&str>) -> CmdResult<()> {
    let shortcuts = app.global_shortcut();
    shortcuts.unregister_all().map_err(err)?;
    if let Some(h) = hotkey {
        shortcuts.register(h).map_err(|e| {
            if english() {
                format!("Cannot set the shortcut {h}; another program may be using it: {e}")
            } else {
                format!("無法設定快捷鍵 {h},可能被其他程式佔用了: {e}")
            }
        })?;
    }
    Ok(())
}

/// Why the saved hotkey couldn't be set when the app started.
struct HotkeyError(Mutex<Option<String>>);

#[tauri::command]
fn hotkey_error(state: State<HotkeyError>) -> Option<String> {
    state.0.lock().unwrap().clone()
}

/// Sets and saves the hotkey; a key that can't be used leaves the old one in place.
#[tauri::command]
fn set_manual_hotkey(app: AppHandle, state: State<HotkeyError>, hotkey: Option<String>) -> CmdResult<()> {
    let mut cfg = config::load().map_err(err)?;
    if let Err(e) = apply_hotkey(&app, hotkey.as_deref()) {
        let _ = apply_hotkey(&app, cfg.manual_hotkey.as_deref());
        return Err(e);
    }
    *state.0.lock().unwrap() = None;
    cfg.manual_hotkey = hotkey;
    config::save(&cfg).map(|_| ()).map_err(err)
}

// ---------- settings ----------

#[tauri::command]
fn get_config() -> CmdResult<Config> {
    config::load().map_err(err)
}

#[tauri::command]
fn save_config(app: AppHandle, cfg: Config) -> CmdResult<()> {
    config::save(&cfg).map_err(err)?;
    // The tray menu follows the interface language.
    let status = app.state::<Background>().status.lock().unwrap().clone();
    update_tray(&app, &status);
    Ok(())
}

#[tauri::command]
fn recordings_dir() -> CmdResult<String> {
    Ok(config::load().map_err(err)?.recordings_dir().map_err(err)?.to_string_lossy().into_owned())
}

#[tauri::command]
fn ffmpeg_available() -> bool {
    clip::ffmpeg_available()
}

// ---------- library ----------

#[derive(Serialize)]
struct MatchSummary {
    video: String,
    name: String,
    info: MatchInfo,
    size: u64,
    recording: bool,
}

fn dir_files(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .map(|rd| rd.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.is_file()).collect())
        .unwrap_or_default()
}

#[tauri::command]
fn list_matches(bg: State<Background>) -> CmdResult<Vec<MatchSummary>> {
    let dir = config::load().map_err(err)?.recordings_dir().map_err(err)?;
    let current = bg.status.lock().unwrap().video.clone();
    let mut out: Vec<MatchSummary> = dir_files(&dir)
        .into_iter()
        .filter(|p| clip::is_video(p))
        // An .mkv is a recording still in progress or being muxed; once the
        // .mp4 exists that one is the match.
        .filter(|p| !(is_mkv(p) && p.with_extension("mp4").exists()))
        .filter_map(|p| {
            let info = MatchInfo::load(&p)?;
            let video = p.to_string_lossy().into_owned();
            Some(MatchSummary {
                name: p.file_stem()?.to_string_lossy().into_owned(),
                size: fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
                recording: is_mkv(&p) || current.as_deref() == Some(video.as_str()),
                video,
                info,
            })
        })
        .collect();
    out.sort_by(|a, b| b.name.cmp(&a.name));
    Ok(out)
}

fn is_mkv(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("mkv"))
}

/// The first call probes the encoders with ffmpeg, so keep it off the UI thread.
#[tauri::command]
async fn encoder_name(codec: ownclips::recorder::VideoCodec) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || ownclips::recorder::encoder_name(codec).map(String::from))
        .await
        .ok()
        .flatten()
}

/// Moves recordings (with their events files) to the recycle bin in one go;
/// a recording in progress is left alone. Returns how many were deleted.
#[tauri::command]
async fn delete_matches(app: AppHandle, videos: Vec<String>) -> CmdResult<usize> {
    let current = app.state::<Background>().status.lock().unwrap().video.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let videos: Vec<PathBuf> = videos
            .into_iter()
            .filter(|v| current.as_deref() != Some(v.as_str()))
            .map(PathBuf::from)
            .filter(|v| v.exists() && !is_mkv(v))
            .collect();
        let files: Vec<PathBuf> = videos
            .iter()
            .flat_map(|v| [MatchInfo::path_for(v), v.with_extension("events.orig.json"), v.clone()])
            .filter(|p| p.exists())
            .collect();
        if !files.is_empty() {
            trash::delete_all(&files).map_err(err)?;
        }
        let _ = app.emit("library-changed", ());
        Ok(videos.len())
    })
    .await
    .map_err(err)?
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[tauri::command]
fn reveal(path: String) -> CmdResult<()> {
    Command::new("explorer")
        .raw_arg(format!("/select,\"{}\"", path.replace('/', "\\")))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(err)
}

#[tauri::command]
fn open_path(path: String) -> CmdResult<()> {
    Command::new("explorer").arg(path.replace('/', "\\")).spawn().map(|_| ()).map_err(err)
}

// ---------- sharing (see share.rs) ----------

#[derive(Serialize)]
struct AccountStatus {
    /// The app has OAuth credentials for this service.
    configured: bool,
    connected: bool,
}

#[derive(Serialize)]
struct ShareStatus {
    google: AccountStatus,
    onedrive: AccountStatus,
}

#[tauri::command]
fn share_status() -> CmdResult<ShareStatus> {
    use ownclips::share::{configured, is_connected, Provider};
    let cfg = config::load().map_err(err)?;
    let st = |p| AccountStatus { configured: configured(p, &cfg), connected: is_connected(p) };
    Ok(ShareStatus { google: st(Provider::Google), onedrive: st(Provider::Onedrive) })
}

/// Opens the browser to sign in; resolves once the account is linked.
#[tauri::command]
async fn connect_account(provider: ownclips::share::Provider) -> CmdResult<()> {
    let cfg = config::load().map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || ownclips::share::connect(provider, &cfg).map_err(|e| format!("{e:#}")))
        .await
        .map_err(err)?
}

#[tauri::command]
fn disconnect_account(provider: ownclips::share::Provider) -> CmdResult<()> {
    ownclips::share::disconnect(provider).map_err(err)
}

#[derive(Serialize, Clone)]
struct ShareProgress {
    path: String,
    sent: u64,
    total: u64,
}

/// Uploads a recording or clip and returns its link, reporting progress as
/// "share-progress" events. Only files inside the recordings folder.
#[tauri::command]
async fn share_file(app: AppHandle, path: String, provider: ownclips::share::Provider) -> CmdResult<ownclips::share::ShareRecord> {
    let cfg = config::load().map_err(err)?;
    let root = cfg.recordings_dir().map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = PathBuf::from(&path);
        let inside = file.canonicalize().ok().zip(root.canonicalize().ok()).is_some_and(|(f, r)| f.starts_with(r));
        if !inside || !file.is_file() || !clip::is_video(&file) {
            return Err(tr("只能分享錄影資料夾內的影片", "Only videos in the recordings folder can be shared"));
        }
        let mut last = 0u64;
        let mut report = |sent: u64, total: u64| {
            // Throttle to ~1% steps so the event channel isn't flooded.
            if sent == total || sent.saturating_sub(last) >= total / 100 {
                last = sent;
                let _ = app.emit("share-progress", ShareProgress { path: path.clone(), sent, total });
            }
        };
        let url = ownclips::share::upload(provider, &file, &cfg, &mut report).map_err(|e| format!("{e:#}"))?;
        ownclips::share::record(&file, provider, &url).map_err(err)?;
        ownclips::share::shared(&file).ok_or_else(|| tr("儲存分享紀錄失敗", "Could not save the share record"))
    })
    .await
    .map_err(err)?
}

#[tauri::command]
fn get_share(path: String) -> Option<ownclips::share::ShareRecord> {
    ownclips::share::shared(Path::new(&path))
}

#[tauri::command]
fn open_url(url: String) -> CmdResult<()> {
    ownclips::share::open_url(&url).map_err(err)
}

#[tauri::command]
async fn cut_range(app: AppHandle, video: String, start: f64, end: f64) -> CmdResult<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = clip::cut_range(Path::new(&video), start, end, if english() { "Highlight" } else { "精選" }).map_err(|e| format!("{e:#}"))?;
        let _ = app.emit("clips-changed", ());
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(err)?
}

/// A clip exported from a match (a file in the recordings' `clips` folder).
#[derive(Serialize)]
struct ClipSummary {
    path: String,
    name: String,
    size: u64,
    /// When the file was written, in ms since the Unix epoch.
    modified_ms: u64,
    /// The recording it was cut from, if that is still around.
    source: Option<String>,
    /// That match's details (map, mode, ...), when known.
    info: Option<MatchInfo>,
    /// Where in the match the clip starts, in seconds (from the file name).
    at: Option<u32>,
}

fn clips_dir() -> CmdResult<PathBuf> {
    Ok(config::load().map_err(err)?.recordings_dir().map_err(err)?.join("clips"))
}

/// Clip files are named "<recording stem> <MM>m<SS>s <label>.<ext>"; the
/// recording stem is the 19-character start time "YYYY-MM-DD HH-MM-SS".
fn clip_origin(dir: &Path, name: &str) -> (Option<PathBuf>, Option<u32>) {
    let Some(stem) = name.get(..19) else { return (None, None) };
    let parent = dir.parent().unwrap_or(dir);
    let source = ["mp4", "mkv"].iter().map(|ext| parent.join(format!("{stem}.{ext}"))).find(|p| p.exists());
    let at = name[19..].split_whitespace().next().and_then(|t| {
        let (m, s) = t.strip_suffix('s')?.split_once('m')?;
        Some(m.parse::<u32>().ok()? * 60 + s.parse::<u32>().ok()?)
    });
    (source, at)
}

#[tauri::command]
fn list_clips() -> CmdResult<Vec<ClipSummary>> {
    let dir = clips_dir()?;
    let mut out: Vec<ClipSummary> = dir_files(&dir)
        .into_iter()
        .filter(|p| clip::is_video(p))
        .filter_map(|p| {
            let meta = fs::metadata(&p).ok()?;
            let name = p.file_stem()?.to_string_lossy().into_owned();
            let (source, at) = clip_origin(&dir, &name);
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            Some(ClipSummary {
                info: source.as_deref().and_then(MatchInfo::load),
                source: source.map(|s| s.to_string_lossy().into_owned()),
                path: p.to_string_lossy().into_owned(),
                size: meta.len(),
                modified_ms,
                name,
                at,
            })
        })
        .collect();
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    Ok(out)
}

/// Moves exported clips to the recycle bin; only files in the clips folder.
#[tauri::command]
async fn delete_clips(app: AppHandle, paths: Vec<String>) -> CmdResult<usize> {
    let dir = clips_dir()?;
    tauri::async_runtime::spawn_blocking(move || {
        let files: Vec<PathBuf> = paths
            .into_iter()
            .map(PathBuf::from)
            .filter(|p| p.parent() == Some(dir.as_path()) && p.is_file() && clip::is_video(p))
            .collect();
        if !files.is_empty() {
            trash::delete_all(&files).map_err(err)?;
        }
        let _ = app.emit("clips-changed", ());
        Ok(files.len())
    })
    .await
    .map_err(err)?
}

/// Runs the current detector over a finished recording again, reporting
/// progress (0..1) as "reanalyze-progress" events.
#[tauri::command]
async fn reanalyze_match(app: AppHandle, video: String) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(&video);
        ownclips::session::reanalyze(&path, |p| {
            let _ = app.emit("reanalyze-progress", (&video, p));
        })
        .map_err(|e| format!("{e:#}"))?;
        let _ = app.emit("library-changed", ());
        Ok(())
    })
    .await
    .map_err(err)?
}

// ---------- storage limit ----------

#[derive(Serialize)]
struct StorageUsage {
    /// Bytes used by finished recordings.
    used: u64,
    /// What applying `limit_gb` would delete.
    delete_count: usize,
    delete_bytes: u64,
}

/// Recordings folder usage, and what a limit of `limit_gb` would delete.
#[tauri::command]
async fn storage_usage(limit_gb: Option<u32>) -> CmdResult<StorageUsage> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = config::load().map_err(err)?.recordings_dir().map_err(err)?;
        let plan = ownclips::storage::plan(&dir, limit_gb.map(|gb| gb as u64 * ownclips::storage::GB));
        Ok(StorageUsage { used: plan.used, delete_count: plan.delete.len(), delete_bytes: plan.freed() })
    })
    .await
    .map_err(err)?
}

/// Applies the saved size limit now; returns how many recordings it deleted.
#[tauri::command]
async fn clean_storage(app: AppHandle) -> CmdResult<usize> {
    tauri::async_runtime::spawn_blocking(move || {
        let (deleted, _) = ownclips::storage::enforce().map_err(|e| format!("{e:#}"))?;
        let _ = app.emit("library-changed", ());
        Ok(deleted)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
fn set_keep(app: AppHandle, video: String, keep: bool) -> CmdResult<()> {
    ownclips::storage::set_keep(Path::new(&video), keep).map_err(|e| format!("{e:#}"))?;
    let _ = app.emit("library-changed", ());
    Ok(())
}

// ---------- updates ----------
// New versions are published on the GitHub release "setup" with a
// latest.json manifest (see tauri.conf.json); installers are signed and
// checked against the public key before installing.

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

#[tauri::command]
async fn check_update(app: AppHandle) -> CmdResult<Option<UpdateInfo>> {
    let update = app.updater().map_err(err)?.check().await.map_err(err)?;
    Ok(update.map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone() }))
}

fn recording(app: &AppHandle) -> bool {
    app.state::<Background>().status.lock().unwrap().state == "recording"
}

/// Downloads and installs the latest version, reporting download progress
/// (0..1) as "update-progress" events. The installer closes the app and
/// starts the new version. Never while recording.
#[tauri::command]
async fn install_update(app: AppHandle) -> CmdResult<()> {
    let busy = || tr("錄影中不能更新,錄影結束後再試", "Cannot update while recording; try again once it ends");
    if recording(&app) {
        return Err(busy());
    }
    let update = app.updater().map_err(err)?.check().await.map_err(err)?.ok_or_else(|| tr("已經是最新版本", "You are up to date"))?;
    let mut received = 0u64;
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                if let Some(total) = total.filter(|&t| t > 0) {
                    let _ = app.emit("update-progress", received as f64 / total as f64);
                }
            },
            || {},
        )
        .await
        .map_err(err)?;
    // A match may have started during the download.
    if recording(&app) {
        return Err(busy());
    }
    stop_background(&app);
    update.install(bytes).map_err(err)
}

// ---------- killfeed calibration ----------

#[derive(Serialize)]
struct GameFrame {
    /// JPEG data URL of the current Valorant window.
    image: String,
    width: u32,
    height: u32,
}

/// Grabs one frame of the Valorant window for the calibration screen.
#[tauri::command]
async fn grab_game_frame() -> CmdResult<GameFrame> {
    tauri::async_runtime::spawn_blocking(|| {
        let window = ownclips::capture::find_valorant_window().map_err(err)?;
        let frame = ownclips::capture::grab_frame(window, Duration::from_secs(3))
            .map_err(|_| tr("沒有擷取到遊戲畫面,請確認 Valorant 視窗沒有被最小化", "Could not capture the game screen; make sure the Valorant window is not minimized"))?;
        let rgb = frame.to_rgb().ok_or_else(|| tr("擷取畫面資料大小不一致", "The captured frame has an inconsistent size"))?;
        Ok(GameFrame {
            image: jpeg_data_url(&rgb, 88)?,
            width: frame.width,
            height: frame.height,
        })
    })
    .await
    .map_err(err)?
}

#[tauri::command]
fn save_region(region: RegionPct) -> CmdResult<()> {
    let mut cfg = config::load().map_err(err)?;
    cfg.killfeed_region = Some(region);
    config::save(&cfg).map(|_| ()).map_err(err)
}

fn main() {
    let app = tauri::Builder::default()
        // Two copies would both record every match: a second launch just
        // brings the running window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![BACKGROUND_ARG]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_manual(app);
                    }
                })
                .build(),
        )
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if config::load().map(|c| c.close_to_tray).unwrap_or(true) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            // The installer ships ffmpeg next to the app.
            if let Ok(dir) = app.path().resource_dir() {
                ownclips::clip::set_bundled_ffmpeg(dir.join("ffmpeg").join("ffmpeg.exe"));
            }
            // Autostart runs the exe at the path saved when it was turned
            // on; save the current one in case the app moved (0.6 moved
            // installs from %LOCALAPPDATA% to Program Files).
            let launcher = app.autolaunch();
            if launcher.is_enabled().unwrap_or(false) {
                let _ = launcher.enable();
            }
            let tray = build_tray(app.handle())?;
            app.manage(tray);
            let bg = start_background(app.handle().clone());
            app.manage(bg);
            let hotkey = config::load().ok().and_then(|c| c.manual_hotkey);
            app.manage(HotkeyError(Mutex::new(apply_hotkey(app.handle(), hotkey.as_deref()).err())));
            // The window starts hidden; launched by autostart it stays in the tray.
            if !std::env::args().any(|a| a == BACKGROUND_ARG) {
                show_main(app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            list_windows,
            start_manual_recording,
            stop_manual_recording,
            window_preview,
            list_monitors,
            monitor_preview,
            list_microphones,
            hotkey_error,
            set_manual_hotkey,
            get_config,
            save_config,
            recordings_dir,
            ffmpeg_available,
            encoder_name,
            list_matches,
            delete_matches,
            reveal,
            open_path,
            cut_range,
            share_status,
            connect_account,
            disconnect_account,
            share_file,
            get_share,
            open_url,
            list_clips,
            delete_clips,
            reanalyze_match,
            storage_usage,
            clean_storage,
            set_keep,
            grab_game_frame,
            save_region,
            get_autostart,
            set_autostart,
            check_update,
            install_update,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build app");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            stop_background(app);
        }
    });
}
