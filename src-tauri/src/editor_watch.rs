use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use notify::event::Flag;
use notify::{Config, Event, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::Emitter;
#[cfg(target_os = "macos")]
use unicode_normalization::UnicodeNormalization;

use crate::fs::expand_home;

const MAX_WATCHED_FILES: usize = 256;
const DEBOUNCE: Duration = Duration::from_millis(50);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChangedFiles {
    paths: Vec<String>,
}

type WatchedFiles = HashMap<PathBuf, BTreeSet<String>>;
type WindowWatchSets = HashMap<String, WatchSet>;
type PendingChanges = HashMap<String, HashSet<PathBuf>>;

#[derive(Default)]
pub struct EditorWatch {
    core: Mutex<Option<WatchCore>>,
    windows: Arc<Mutex<WindowWatchSets>>,
}

#[derive(Clone)]
struct DirectoryWatch {
    path: PathBuf,
    files: usize,
}

#[derive(Clone, Default)]
struct WatchSet {
    files: WatchedFiles,
    directories: HashMap<PathBuf, DirectoryWatch>,
}

struct WatchCore {
    watcher: Option<Box<dyn Watcher + Send>>,
    windows: Arc<Mutex<WindowWatchSets>>,
    directories: HashMap<PathBuf, DirectoryWatch>,
    worker: Option<JoinHandle<()>>,
}

#[tauri::command]
pub fn editor_watch_set(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, EditorWatch>,
    paths: Vec<String>,
) -> Result<(), String> {
    state.set_paths(window.label(), paths, move |label, payload| {
        if let Err(error) = app.emit_to(label, "editor-files-changed", payload) {
            eprintln!("[editor-watch] could not emit changes: {error}");
        }
    })
}

impl EditorWatch {
    fn set_paths(
        &self,
        label: &str,
        paths: Vec<String>,
        emit: impl Fn(&str, ChangedFiles) + Send + 'static,
    ) -> Result<(), String> {
        if paths.len() > MAX_WATCHED_FILES {
            return Err(format!(
                "Cannot watch more than {MAX_WATCHED_FILES} editor files."
            ));
        }
        let nonempty = !paths.is_empty();
        // Reject bad input before touching an existing native stream.
        let desired = WatchSet::from_paths(paths)?;
        let mut slot = self.core.lock().map_err(|error| error.to_string())?;
        let mut windows = self
            .windows
            .lock()
            .map_err(|error| error.to_string())?
            .clone();
        if nonempty {
            windows.insert(label.to_string(), desired);
        } else {
            windows.remove(label);
        }
        if slot.is_none() && !windows.is_empty() {
            *slot = Some(WatchCore::new(Arc::clone(&self.windows), emit)?);
        }
        if let Some(core) = slot.as_mut() {
            if let Err(error) = core.set_paths(windows) {
                // FSEvents can stop its previous stream before an update fails.
                // Discard the backend so even an unchanged retry reattaches it.
                *slot = None;
                return Err(error);
            }
        } else {
            *self.windows.lock().map_err(|error| error.to_string())? = windows;
        }
        Ok(())
    }

    pub fn remove_window(&self, label: &str) {
        let mut slot = self.core.lock().unwrap_or_else(|error| error.into_inner());
        let mut windows = self
            .windows
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        windows.remove(label);
        if let Some(core) = slot.as_mut() {
            if let Err(error) = core.set_paths(windows.clone()) {
                *slot = None;
                eprintln!("[editor-watch] could not remove window {label}: {error}");
            }
        }
        // Retain surviving subscriptions even if the native stream failed;
        // the next set_paths call rebuilds it with a real emission callback.
        *self
            .windows
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = windows;
    }
}

fn parent_directory(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn comparison_key(path: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        PathBuf::from(
            path.to_string_lossy()
                .to_lowercase()
                .nfc()
                .collect::<String>(),
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        path.to_path_buf()
    }
}

fn file_key(path: &Path) -> PathBuf {
    let parent = parent_directory(path);
    let parent = parent
        .canonicalize()
        .unwrap_or_else(|_| parent.to_path_buf());
    comparison_key(
        &path
            .file_name()
            .map_or_else(|| path.to_path_buf(), |name| parent.join(name)),
    )
}

impl WatchCore {
    fn new(
        windows: Arc<Mutex<WindowWatchSets>>,
        emit: impl Fn(&str, ChangedFiles) + Send + 'static,
    ) -> Result<Self, String> {
        let (sender, receiver) = mpsc::channel();
        let watcher = RecommendedWatcher::new(
            move |event: notify::Result<Event>| match event {
                Ok(event) => {
                    let _ = sender.send(event);
                }
                Err(error) => {
                    // A dropped event buffer or backend error: re-check every
                    // open file rather than miss a change.
                    eprintln!("[editor-watch] {error}");
                    let _ = sender.send(Event::new(EventKind::Other).set_flag(Flag::Rescan));
                }
            },
            Config::default()
                .with_fsevent_latency(DEBOUNCE)
                // Rereading a changed file must not trigger another change.
                .with_event_kinds(EventKindMask::CORE | EventKindMask::ACCESS_CLOSE),
        )
        .map_err(|error| error.to_string())?;
        let worker_windows = Arc::clone(&windows);
        let worker = thread::Builder::new()
            .name("editor-watch".into())
            .spawn(move || emit_changes(receiver, worker_windows, emit))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            watcher: Some(Box::new(watcher)),
            windows,
            directories: HashMap::new(),
            worker: Some(worker),
        })
    }

    fn set_paths(&mut self, windows: WindowWatchSets) -> Result<(), String> {
        let mut directories: HashMap<PathBuf, DirectoryWatch> = HashMap::new();
        for set in windows.values() {
            for (key, directory) in &set.directories {
                directories
                    .entry(key.clone())
                    .and_modify(|current| current.files += directory.files)
                    .or_insert_with(|| directory.clone());
            }
        }

        // The native callback only queues events, so holding this lock while
        // changing watches makes the replacement atomic for the emit thread.
        let mut current = self.windows.lock().map_err(|error| error.to_string())?;
        let watcher = self.watcher.as_mut().expect("watcher exists until drop");
        for (key, directory) in &directories {
            if !self.directories.contains_key(key) {
                watcher
                    .watch(&directory.path, RecursiveMode::NonRecursive)
                    .map_err(|error| error.to_string())?;
            }
        }
        for (key, directory) in &self.directories {
            if !directories.contains_key(key) {
                if let Err(error) = watcher.unwatch(&directory.path) {
                    if !matches!(error.kind, notify::ErrorKind::WatchNotFound) {
                        return Err(error.to_string());
                    }
                }
            }
        }
        *current = windows;
        self.directories = directories;
        Ok(())
    }
}

impl WatchSet {
    fn from_paths(paths: Vec<String>) -> Result<Self, String> {
        let mut desired = Self::default();
        for original in paths {
            let path = expand_home(&original);
            let name = path
                .file_name()
                .ok_or_else(|| "Invalid file name.".to_string())?;
            let parent = parent_directory(&path);
            let parent = match parent.canonicalize() {
                Ok(parent) => parent,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(format!("{}: {error}", parent.display())),
            };
            desired.add_path(&parent.join(name), &original);
            // Keep the link entry watched for retargets/deletion, and also
            // observe changes to a target outside the link's own directory.
            if let Ok(target) = path.canonicalize() {
                desired.add_path(&target, &original);
            }
        }
        Ok(desired)
    }

    fn add_path(&mut self, path: &Path, original: &str) {
        let key = comparison_key(path);
        if !self.files.contains_key(&key) {
            let parent = parent_directory(path);
            self.directories
                .entry(comparison_key(parent))
                .or_insert_with(|| DirectoryWatch {
                    path: parent.to_path_buf(),
                    files: 0,
                })
                .files += 1;
        }
        self.files
            .entry(key)
            .or_default()
            .insert(original.to_string());
    }
}

impl Drop for WatchCore {
    fn drop(&mut self) {
        // Dropping the watcher closes the channel and wakes the idle worker.
        self.watcher.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn collect_matches(event: Event, windows: &Mutex<WindowWatchSets>, pending: &mut PendingChanges) {
    let windows = windows.lock().unwrap_or_else(|error| error.into_inner());
    if event.need_rescan() {
        for (label, set) in windows.iter() {
            pending
                .entry(label.clone())
                .or_default()
                .extend(set.files.keys().cloned());
        }
        return;
    }
    for path in event.paths {
        let key = file_key(&path);
        for (label, set) in windows.iter() {
            if set.files.contains_key(&key) {
                pending
                    .entry(label.clone())
                    .or_default()
                    .insert(key.clone());
            }
        }
    }
}

fn emit_pending(
    windows: &Mutex<WindowWatchSets>,
    pending: PendingChanges,
    emit: &impl Fn(&str, ChangedFiles),
) {
    let payloads: Vec<_> = {
        let windows = windows.lock().unwrap_or_else(|error| error.into_inner());
        pending
            .into_iter()
            .filter_map(|(label, keys)| {
                let set = windows.get(&label)?;
                let paths: BTreeSet<_> = keys
                    .into_iter()
                    .filter_map(|key| set.files.get(&key))
                    .flatten()
                    .cloned()
                    .collect();
                if paths.is_empty() {
                    None
                } else {
                    Some((
                        label,
                        ChangedFiles {
                            paths: paths.into_iter().collect(),
                        },
                    ))
                }
            })
            .collect()
    };
    for (label, payload) in payloads {
        emit(&label, payload);
    }
}

fn emit_changes(
    receiver: mpsc::Receiver<Event>,
    windows: Arc<Mutex<WindowWatchSets>>,
    emit: impl Fn(&str, ChangedFiles),
) {
    while let Ok(event) = receiver.recv() {
        let mut pending = PendingChanges::new();
        collect_matches(event, &windows, &mut pending);
        if pending.is_empty() {
            continue;
        }
        let deadline = Instant::now() + DEBOUNCE;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            match receiver.recv_timeout(remaining) {
                Ok(event) => collect_matches(event, &windows, &mut pending),
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    emit_pending(&windows, pending, &emit);
                    return;
                }
            }
        }
        emit_pending(&windows, pending, &emit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct RecordingWatcher {
        watched: Arc<Mutex<HashSet<PathBuf>>>,
    }

    impl Watcher for RecordingWatcher {
        fn new<F: notify::EventHandler>(_: F, _: Config) -> notify::Result<Self> {
            Ok(Self::default())
        }

        fn watch(&mut self, path: &Path, _: RecursiveMode) -> notify::Result<()> {
            self.watched.lock().unwrap().insert(path.to_path_buf());
            Ok(())
        }

        fn unwatch(&mut self, path: &Path) -> notify::Result<()> {
            assert!(self.watched.lock().unwrap().remove(path));
            Ok(())
        }

        fn kind() -> notify::WatcherKind {
            notify::WatcherKind::NullWatcher
        }
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("editor-watch-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn keys_resolve_parent_aliases_even_when_the_file_is_deleted() {
        let dir = TempDir::new();
        let alias = dir.0.join(".").join("missing.txt");
        assert_eq!(file_key(&alias), file_key(&dir.0.join("missing.txt")));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_targets_watch_both_parents_and_keep_original_paths() {
        let links = TempDir::new();
        let targets = TempDir::new();
        let target = targets.0.join("target.txt");
        let link = links.0.join("link.txt");
        std::fs::write(&target, "old").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let original = link.to_string_lossy().into_owned();
        let set = WatchSet::from_paths(vec![original.clone()]).unwrap();
        assert_eq!(set.directories.len(), 2);
        assert_eq!(
            set.files.get(&file_key(&target)),
            Some(&BTreeSet::from([original.clone()]))
        );
        let windows = Mutex::new(HashMap::from([("main".to_string(), set)]));
        let mut pending = PendingChanges::new();
        collect_matches(
            Event::new(notify::EventKind::Any).add_path(target.clone()),
            &windows,
            &mut pending,
        );
        let emitted = Mutex::new(Vec::new());
        emit_pending(&windows, pending, &|label, payload| {
            emitted
                .lock()
                .unwrap()
                .push((label.to_string(), payload.paths));
        });
        assert_eq!(
            *emitted.lock().unwrap(),
            vec![("main".to_string(), vec![original])]
        );

        std::fs::remove_file(&target).unwrap();
        let dangling = WatchSet::from_paths(vec![link.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(dangling.directories.len(), 1);
        assert!(dangling.files.contains_key(&file_key(&link)));
    }

    #[test]
    fn windows_keep_independent_watch_sets() {
        let first_dir = TempDir::new();
        let second_dir = TempDir::new();
        let first = first_dir.0.join("a.txt").to_string_lossy().into_owned();
        let second = second_dir.0.join("b.txt").to_string_lossy().into_owned();
        let state = EditorWatch::default();
        let watcher = RecordingWatcher::default();
        let watched = Arc::clone(&watcher.watched);
        *state.core.lock().unwrap() = Some(WatchCore {
            watcher: Some(Box::new(watcher)),
            windows: Arc::clone(&state.windows),
            directories: HashMap::new(),
            worker: None,
        });
        state
            .set_paths("main", vec![first.clone()], |_, _| {})
            .unwrap();
        state
            .set_paths("window-2", vec![second.clone()], |_, _| {})
            .unwrap();
        assert_eq!(watched.lock().unwrap().len(), 2);
        assert_eq!(state.windows.lock().unwrap().len(), 2);

        let mut pending = PendingChanges::new();
        collect_matches(
            Event::new(notify::EventKind::Any).add_path(PathBuf::from(&first)),
            &state.windows,
            &mut pending,
        );
        let emitted = Mutex::new(Vec::new());
        emit_pending(&state.windows, pending, &|label, payload| {
            emitted
                .lock()
                .unwrap()
                .push((label.to_string(), payload.paths));
        });
        assert_eq!(
            *emitted.lock().unwrap(),
            vec![("main".to_string(), vec![first.clone()])]
        );

        state.remove_window("main");
        assert_eq!(
            *watched.lock().unwrap(),
            HashSet::from([second_dir.0.canonicalize().unwrap()])
        );
        assert_eq!(state.windows.lock().unwrap().len(), 1);
        assert!(state.windows.lock().unwrap().contains_key("window-2"));
        let mut pending = PendingChanges::new();
        collect_matches(
            Event::new(notify::EventKind::Any).add_path(PathBuf::from(&first)),
            &state.windows,
            &mut pending,
        );
        assert!(pending.is_empty());

        let mut pending = PendingChanges::new();
        collect_matches(
            Event::new(notify::EventKind::Any).add_path(PathBuf::from(&second)),
            &state.windows,
            &mut pending,
        );
        emitted.lock().unwrap().clear();
        emit_pending(&state.windows, pending, &|label, payload| {
            emitted
                .lock()
                .unwrap()
                .push((label.to_string(), payload.paths));
        });
        assert_eq!(
            *emitted.lock().unwrap(),
            vec![("window-2".to_string(), vec![second.clone()])]
        );

        // Sharing a directory adds no second native watch and closing one
        // window keeps it until the final subscriber closes.
        state.set_paths("main", vec![second], |_, _| {}).unwrap();
        assert_eq!(watched.lock().unwrap().len(), 1);
        state.remove_window("window-2");
        assert_eq!(watched.lock().unwrap().len(), 1);
        state.remove_window("main");
        assert!(watched.lock().unwrap().is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn keys_match_var_private_var_and_case_differences() {
        let canonical = Path::new("/private/var/monocode-watch-missing.txt");
        let alias = Path::new("/var/monocode-watch-missing.txt");
        assert_eq!(file_key(canonical), file_key(alias));
        assert_eq!(
            file_key(canonical),
            file_key(&alias.with_file_name("MONOCODE-WATCH-MISSING.TXT"))
        );
        assert_eq!(
            file_key(canonical),
            file_key(&PathBuf::from(alias.to_string_lossy().to_uppercase()))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn keys_match_equivalent_unicode_file_names() {
        let dir = TempDir::new();
        assert_eq!(
            file_key(&dir.0.join("café.md")),
            file_key(&dir.0.join("cafe\u{301}.md"))
        );
    }

    #[test]
    fn invalid_paths_preserve_the_existing_backend() {
        let state = EditorWatch::default();
        let dir = TempDir::new();
        state
            .set_paths(
                "main",
                vec![dir.0.join("absent/file.txt").to_string_lossy().into_owned()],
                |_, _| {},
            )
            .unwrap();
        let original_thread = state
            .core
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .worker
            .as_ref()
            .unwrap()
            .thread()
            .id();
        for _ in 0..2 {
            let root = std::env::current_dir()
                .unwrap()
                .ancestors()
                .last()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            assert!(state.set_paths("main", vec![root], |_, _| {}).is_err());
            let guard = state.core.lock().unwrap();
            assert_eq!(
                guard
                    .as_ref()
                    .unwrap()
                    .worker
                    .as_ref()
                    .unwrap()
                    .thread()
                    .id(),
                original_thread
            );
        }
        state.set_paths("main", vec![], |_, _| {}).unwrap();
        assert!(state
            .core
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .directories
            .is_empty());
    }

    #[test]
    fn empty_sets_are_lazy_and_excess_paths_are_refused() {
        let state = EditorWatch::default();
        state
            .set_paths("main", vec![], |_, _| panic!("empty set emitted"))
            .unwrap();
        assert!(state.core.lock().unwrap().is_none());
        assert!(state
            .set_paths("main", vec!["unused".into(); 257], |_, _| {})
            .is_err());
        assert!(state.core.lock().unwrap().is_none());
    }

    #[test]
    fn clearing_last_window_after_backend_failure_removes_retained_subscription() {
        let state = EditorWatch::default();
        let dir = TempDir::new();
        let set =
            WatchSet::from_paths(vec![dir.0.join("a.txt").to_string_lossy().into_owned()]).unwrap();
        // A failed native update drops the core but preserves subscriptions.
        state
            .windows
            .lock()
            .unwrap()
            .insert("main".to_string(), set);
        state
            .set_paths("main", vec![], |_, _| panic!("empty set emitted"))
            .unwrap();
        assert!(state.windows.lock().unwrap().is_empty());
        assert!(state.core.lock().unwrap().is_none());
    }

    #[test]
    fn watch_sets_deduplicate_files_refcount_directories_and_skip_missing_parents() {
        let dir = TempDir::new();
        let first = dir.0.join("first.txt").to_string_lossy().into_owned();
        let second = dir.0.join("second.txt").to_string_lossy().into_owned();
        for _ in 0..2 {
            let set =
                WatchSet::from_paths(vec![first.clone(), first.clone(), second.clone()]).unwrap();
            assert_eq!(set.files.len(), 2);
            assert_eq!(set.directories.len(), 1);
            assert_eq!(set.directories.values().next().unwrap().files, 2);
        }
        let set = WatchSet::from_paths(vec![second]).unwrap();
        assert_eq!(set.directories.values().next().unwrap().files, 1);
        let missing = dir.0.join("absent/file.txt").to_string_lossy().into_owned();
        let set = WatchSet::from_paths(vec![missing]).unwrap();
        assert!(set.directories.is_empty());
        assert!(set.files.is_empty());
    }

    #[test]
    fn worker_debounces_all_event_kinds_and_returns_only_original_paths() {
        use notify::event::{CreateKind, ModifyKind, RemoveKind, RenameMode};

        let dir = TempDir::new();
        let path = dir.0.join("open.txt");
        let original = dir.0.join("./open.txt").to_string_lossy().into_owned();
        let windows = Arc::new(Mutex::new(HashMap::from([(
            "main".to_string(),
            WatchSet::from_paths(vec![original.clone()]).unwrap(),
        )])));
        let (events, receiver) = mpsc::channel();
        let (emitted, changes) = mpsc::channel();
        let worker = thread::spawn(move || {
            emit_changes(receiver, windows, move |label, payload| {
                assert_eq!(label, "main");
                emitted.send(payload).unwrap();
            })
        });
        for kind in [
            notify::EventKind::Create(CreateKind::File),
            notify::EventKind::Modify(ModifyKind::Any),
            notify::EventKind::Remove(RemoveKind::File),
            notify::EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            notify::EventKind::Any,
        ] {
            events
                .send(
                    Event::new(kind)
                        .add_path(dir.0.join("sibling.txt"))
                        .add_path(path.clone()),
                )
                .unwrap();
        }
        assert_eq!(
            changes.recv_timeout(Duration::from_secs(2)).unwrap().paths,
            vec![original]
        );
        assert!(changes.recv_timeout(DEBOUNCE * 2).is_err());
        drop(events);
        worker.join().unwrap();
    }

    #[test]
    fn a_rescan_event_reports_every_watched_file() {
        let dir = TempDir::new();
        let a = dir.0.join("a.txt").to_string_lossy().into_owned();
        let b = dir.0.join("b.txt").to_string_lossy().into_owned();
        let windows = Arc::new(Mutex::new(HashMap::from([(
            "main".to_string(),
            WatchSet::from_paths(vec![a.clone(), b.clone()]).unwrap(),
        )])));
        let (events, receiver) = mpsc::channel();
        let (emitted, changes) = mpsc::channel();
        let worker = thread::spawn(move || {
            emit_changes(receiver, windows, move |_, payload| {
                emitted.send(payload).unwrap();
            })
        });
        events
            .send(Event::new(EventKind::Other).set_flag(Flag::Rescan))
            .unwrap();
        let mut paths = changes.recv_timeout(Duration::from_secs(2)).unwrap().paths;
        paths.sort();
        assert_eq!(paths, vec![a, b]);
        drop(events);
        worker.join().unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_watcher_survives_atomic_replacements_and_ignores_unwatched_files() {
        let dir = TempDir::new();
        let file = dir.0.join("open.txt");
        let sibling = dir.0.join("sibling.txt");
        std::fs::write(&file, "before").unwrap();
        let original = file.to_string_lossy().into_owned();
        let (sender, changes) = mpsc::channel();
        let state = EditorWatch::default();
        state
            .set_paths("main", vec![original.clone()], move |label, payload| {
                assert_eq!(label, "main");
                sender.send(payload).unwrap();
            })
            .unwrap();
        state
            .set_paths("main", vec![original.clone()], |_, _| {})
            .unwrap();

        std::fs::read(&file).unwrap();
        std::fs::write(&sibling, "unwatched").unwrap();
        assert!(changes.recv_timeout(Duration::from_millis(200)).is_err());
        for content in ["first replacement", "second replacement"] {
            let temporary = dir.0.join("replacement.tmp");
            std::fs::write(&temporary, content).unwrap();
            let start = Instant::now();
            std::fs::rename(&temporary, &file).unwrap();
            assert_eq!(
                changes.recv_timeout(Duration::from_secs(2)).unwrap().paths,
                vec![original.clone()]
            );
            assert!(start.elapsed() < Duration::from_secs(2));
            // Let any extra native events for this rename drain before proving
            // that the next replacement is observed by the retained watch.
            while let Ok(payload) = changes.recv_timeout(Duration::from_millis(100)) {
                assert_eq!(payload.paths, vec![original.clone()]);
            }
        }

        state.set_paths("main", vec![], |_, _| {}).unwrap();
        while changes.try_recv().is_ok() {}
        std::fs::write(&file, "closed").unwrap();
        std::fs::write(&sibling, "still unwatched").unwrap();
        assert!(changes.recv_timeout(Duration::from_millis(200)).is_err());
    }
}
