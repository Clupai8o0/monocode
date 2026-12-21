//! One answer for native notifications, in-app cues and the terminal's alerts.py.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Condvar, LazyLock, Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};
use Permission::*;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(test)]
mod tests;

const BROKEN: &str = "places.json can't be read. Fix or delete it, then try again.";
const OFF: &str = "Location is off for MonoCode. Allow it in System Settings.";

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Places,
    Always,
    Never,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum Permission {
    #[default]
    Unknown,
    Prompt,
    Granted,
    Denied,
    Off,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Config {
    mode: Mode,
    places: Vec<Place>,
    #[serde(skip)]
    broken: bool,
}

#[derive(Default, Deserialize, Serialize)]
struct Place {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    lat: Option<f64>,
    lon: Option<f64>,
    #[serde(default = "default_radius")]
    radius: f64,
}

fn default_radius() -> f64 {
    150.0
}

fn clean_name(name: &str) -> Result<String, String> {
    let name: String = name.trim().chars().take(40).collect();
    (!name.is_empty()).then_some(name).ok_or_else(|| "Give the place a name".into())
}

impl Config {
    fn load(dir: &Path) -> Self {
        let bytes = match fs::read(dir.join("places.json")) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Self::default(),
            result => result.unwrap_or_default(),
        };
        let Ok(mut config) = serde_json::from_slice::<Self>(&bytes) else {
            return Self { broken: true, ..Self::default() };
        };
        // Keep every saved place, even past the limit; only adding checks it.
        for p in &mut config.places {
            p.radius = p.radius.clamp(50., 2000.);
            p.name = p.name.chars().take(40).collect();
        }
        config
    }

    fn wants_location(&self) -> bool {
        self.mode == Mode::Places && self.places.iter().any(|p| p.lat.zip(p.lon).is_some())
    }

    fn add(&mut self, name: String, radius: Option<f64>, f: Fix) -> Result<(), String> {
        let key = name.to_lowercase();
        let index = self.places.iter().position(|p| p.name.to_lowercase() == key);
        let p = match index {
            Some(i) => &mut self.places[i],
            None if self.places.len() >= 20 => return Err("At most 20 places".into()),
            None => self.places.push_mut(Place::default()),
        };
        p.name = name;
        p.lat = Some(f.lat);
        p.lon = Some(f.lon);
        p.radius = radius.unwrap_or_else(default_radius).clamp(50., 2000.);
        Ok(())
    }
}

fn write(dir: &Path, name: &str, value: impl Serialize) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    // One temp file per process, so the old app and Next never share one.
    let tmp = dir.join(format!("{name}.{}.tmp", std::process::id()));
    fs::write(&tmp, serde_json::to_vec(&value)?)?;
    fs::rename(tmp, dir.join(name))
}

#[derive(Clone, Copy, Deserialize, PartialEq, Debug)]
struct Fix {
    lat: f64,
    lon: f64,
    accuracy: f64,
    #[serde(skip)]
    at: u64,
}

impl Fix {
    fn distance(self, p: &Place) -> Option<f64> {
        let (a, b) = (self.lat.to_radians(), p.lat?.to_radians());
        let dl = (p.lon? - self.lon).to_radians();
        let h = ((b - a) / 2.).sin().powi(2) + a.cos() * b.cos() * (dl / 2.).sin().powi(2);
        Some(2. * 6_371_000. * h.sqrt().min(1.).asin())
    }
}

#[derive(Clone, Serialize, PartialEq)]
struct Decision {
    ring: bool,
    place: Option<String>,
    reason: &'static str,
}

fn decide(c: &Config, fix: Option<Fix>, permission: Permission, now: u64) -> Decision {
    let answer = |ring, reason, place| Decision { ring, reason, place };
    let fix = fix.filter(|f| now.saturating_sub(f.at) <= 900);
    let f = match (c.mode, fix) {
        (Mode::Always, _) => return answer(true, "always", None),
        (Mode::Never, _) => return answer(false, "never", None),
        _ if !c.wants_location() => return answer(true, "noPlaces", None),
        _ if matches!(permission, Denied | Off) => return answer(true, "denied", None),
        (_, None) => return answer(true, "noFix", None),
        (_, Some(f)) => f,
    };
    let inside = c.places.iter().filter_map(|p| {
        let d = f.distance(p)?;
        (d <= p.radius + f.accuracy.clamp(0., 100.)).then_some((d, p))
    });
    match inside.min_by(|a, b| a.0.total_cmp(&b.0)) {
        Some((_, p)) => answer(true, "atPlace", Some(p.name.clone())),
        None => answer(false, "away", None),
    }
}

fn publish(dir: &Path, d: &Decision, at: u64) -> io::Result<()> {
    let body = json!({"at":at,"place":d.place,"reason":d.reason,"ring":d.ring});
    write(dir, "location.json", body)
}

fn now() -> u64 {
    UNIX_EPOCH.elapsed().unwrap_or_default().as_secs()
}

fn debug_env(key: &str) -> Option<String> {
    cfg!(debug_assertions).then(|| std::env::var(key).ok()).flatten().filter(|v| !v.is_empty())
}

fn interval(seconds: u64, ms: Option<u64>) -> Duration {
    Duration::from_millis(ms.unwrap_or(seconds * 1000).max(100))
}

#[derive(Clone, Serialize)]
pub struct Status {
    #[serde(flatten)]
    decision: Decision,
    #[serde(flatten)]
    details: Value,
}

#[derive(Default)]
struct State<'a> {
    dir: Option<&'a Path>,
    config: Config,
    fix: Option<Fix>,
    permission: Permission,
    error: Option<String>,
    saving: bool,
    poll_ms: Option<u64>,
    dirty: bool,
    add_requested: Option<Instant>,
    last_poll: Option<Instant>,
    /// When CoreLocation (or the fake) last handed over a fix.
    fixed_at: Option<Instant>,
    /// Set while location.json cannot be written, so the panel says why.
    write_error: Option<String>,
}

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static STATE: LazyLock<Mutex<State<'static>>> = LazyLock::new(Default::default);
static WAKE: Condvar = Condvar::new();
static REV: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn state() -> MutexGuard<'static, State<'static>> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

impl State<'_> {
    fn changed(&mut self) {
        self.dirty = true;
        WAKE.notify_one();
    }

    fn record(&mut self, permission: Permission, fix: Option<Fix>) {
        if fix.is_some() && self.dir.is_some() {
            self.fixed_at = Some(Instant::now());
        }
        let fix = fix.or(self.fix).filter(|_| permission == Granted);
        if self.dir.is_some() && (self.permission != permission || self.fix != fix) {
            self.permission = permission;
            self.fix = fix;
            self.error = None;
            self.changed();
        }
    }

    fn poll(&self) -> Duration {
        interval(if self.saving { 720 } else { 180 }, self.poll_ms)
    }

    fn next_poll(&self) -> Duration {
        match self.last_poll {
            _ if self.add_requested > self.last_poll => Duration::ZERO,
            _ if !self.config.wants_location() => Duration::MAX,
            Some(t) => self.poll().saturating_sub(t.elapsed()),
            None => Duration::ZERO,
        }
    }

    fn status(&self) -> Status {
        let at = now();
        let age = self.fix.map(|f| at.saturating_sub(f.at));
        let fix = self.fix.filter(|f| at.saturating_sub(f.at) <= 900);
        let mut decision = decide(&self.config, self.fix, self.permission, at);
        let mut error = self.error.as_deref().or(self.write_error.as_deref());
        if self.dir.is_none() {
            decision.reason = "always";
            error = ROOT.get().is_none().then_some("off in smoke runs");
        } else if self.config.broken {
            error = Some(BROKEN);
        }
        let places: Vec<_> = self.config.places.iter().map(|p| json!({
            "name": p.name, "radius": p.radius, "located": p.lat.zip(p.lon).is_some(),
            "distance": fix.and_then(|f| f.distance(p)), "here": decision.place.as_ref() == Some(&p.name)
        })).collect();
        let details = json!({
            "mode":self.config.mode, "permission":self.permission, "fixAgeSecs":age,
            "accuracy":fix.map(|f| f.accuracy), "places":places, "error":error,
            "saving":self.saving, "pollSecs":self.poll().as_secs_f64(),
            // Built under the state lock, so a higher rev is always newer state.
            "rev":REV.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
        });
        Status { decision, details }
    }

    // Recheck the file before edits, including after waiting for an add-here fix.
    fn editable(&mut self, dir: &Path) -> Result<Config, String> {
        let next = Config::load(dir);
        if next.broken {
            self.config = next;
            self.changed();
            return Err(BROKEN.into());
        }
        Ok(next)
    }

    fn change(&mut self, edit: impl FnOnce(&mut Config) -> Result<(), String>) -> Result<Status, String> {
        let Some(dir) = self.dir else { return Ok(self.status()) };
        let mut next = self.editable(dir)?;
        edit(&mut next)?;
        write(dir, "places.json", &next).map_err(|e| e.to_string())?;
        self.config = next;
        self.changed();
        Ok(self.status())
    }
}

pub fn ring_allowed() -> bool {
    let s = state();
    s.dir.is_none() || decide(&s.config, s.fix, s.permission, now()).ring
}

#[tauri::command]
pub fn ring_places_status() -> Status {
    state().status()
}

#[tauri::command]
pub fn ring_places_set_mode(mode: Mode) -> Result<Status, String> {
    state().change(|c| {
        c.mode = mode;
        Ok(())
    })
}

#[tauri::command]
pub fn ring_places_remove(name: String) -> Result<Status, String> {
    state().change(|c| {
        c.places.retain(|p| p.name != name);
        Ok(())
    })
}

#[tauri::command]
pub fn ring_places_set_saving(on: bool) {
    let mut s = state();
    if s.dir.is_some() && s.saving != on {
        s.saving = on;
        s.changed();
    }
}

#[tauri::command(async)]
pub fn ring_places_open_settings() -> Result<(), String> {
    if state().dir.is_some() && cfg!(target_os = "macos") {
        open::that("x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn ring_places_set_enabled(on: bool) {
    let mut s = state();
    let dir = ROOT.get().filter(|_| on).map(PathBuf::as_path);
    if s.dir != dir {
        let config = dir.map(Config::load).unwrap_or_default();
        let poll_ms = debug_env("MONOCODE_RING_POLL_MS").and_then(|v| v.parse().ok());
        *s = State { dir, config, poll_ms, saving: s.saving, ..State::default() };
        if on && !cfg!(target_os = "macos") && debug_env("MONOCODE_FAKE_LOCATION").is_none() {
            s.permission = Off;
        }
        s.changed();
    }
}

#[tauri::command]
pub async fn ring_places_add_here(name: String, radius: Option<f64>) -> Result<Status, String> {
    let start = Instant::now();
    let name = {
        let mut s = state();
        let Some(dir) = s.dir else { return Ok(s.status()) };
        s.editable(dir)?;
        let name = clean_name(&name)?;
        s.add_requested = Some(start);
        WAKE.notify_one();
        name
    };
    while start.elapsed() < Duration::from_secs(10) {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut s = state();
        if s.last_poll < Some(start) {
            continue;
        }
        if matches!(s.permission, Denied | Off) {
            s.add_requested = None;
            return Err(OFF.into());
        }
        // A macOS request returns at once; wait for the fix it brings.
        let fresh = s.fixed_at >= Some(start);
        if let Some(f) = s.fix.filter(|f| fresh && now().saturating_sub(f.at) < 60) {
            s.add_requested = None;
            return s.change(|c| c.add(name, radius, f));
        }
    }
    Err("No location yet. Try again in a moment.".into())
}

fn fake(path: &Path) -> (Permission, Option<Fix>) {
    let bytes = fs::read(path).unwrap_or_default();
    if let Ok(mut f) = serde_json::from_slice::<Fix>(&bytes) {
        f.at = now();
        return (Granted, Some(f));
    }
    let v: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    (serde_json::from_value(v["permission"].clone()).unwrap_or(Granted), None)
}

pub fn start(app: &AppHandle) {
    let dir = match debug_env("MONOCODE_PLACES_DIR") {
        Some(dir) => PathBuf::from(dir),
        None if crate::smoke::is_enabled(app) => return,
        None => match crate::dirs_home() {
            Some(home) => PathBuf::from(home).join(".local/state/monocode-fork"),
            None => return,
        },
    };
    if ROOT.set(dir).is_ok() {
        let app = app.clone();
        std::thread::spawn(move || run(app));
    }
}

fn run(app: AppHandle) {
    let tick = interval(60, debug_env("MONOCODE_RING_TICK_MS").and_then(|v| v.parse().ok()));
    let source = debug_env("MONOCODE_FAKE_LOCATION").map(PathBuf::from);
    let mut last_tick = Instant::now();
    let mut previous = None;
    loop {
        let mut s = WAKE.wait_while(state(), |s| s.dir.is_none()).unwrap();
        let until = s.next_poll();
        if until.is_zero() {
            drop(s);
            if let Some(path) = &source {
                let (permission, fix) = fake(path);
                state().record(permission, fix);
            } else {
                #[cfg(target_os = "macos")]
                let _ = app.run_on_main_thread(macos::request);
                #[cfg(not(target_os = "macos"))]
                state().record(Off, None);
            }
            let mut s = state();
            if s.dir.is_some() {
                s.last_poll = Some(Instant::now());
            }
            continue;
        }
        let wait = tick.saturating_sub(last_tick.elapsed()).min(until);
        if !s.dirty && !wait.is_zero() {
            drop(WAKE.wait_timeout(s, wait));
            continue;
        }
        let status = s.status();
        let emit = s.dirty || previous.as_ref() != Some(&status.decision);
        s.dirty = false;
        if last_tick.elapsed() >= tick {
            last_tick = Instant::now();
        }
        let dir = s.dir.unwrap();
        drop(s);
        let write_error = publish(dir, &status.decision, now())
            .err()
            .map(|e| format!("Can't write location.json: {e}"));
        let mut s = state();
        let emit = emit || s.write_error != write_error;
        s.write_error = write_error;
        let status = s.status();
        drop(s);
        if emit {
            previous = Some(status.decision.clone());
            let _ = app.emit("ring-places://status", status);
        }
    }
}
