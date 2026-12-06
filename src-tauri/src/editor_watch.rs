use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use notify::{Config, Event, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher};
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

#[derive(Default)]
pub struct EditorWatch {
    core: Mutex<Option<WatchCore>>,
}

struct DirectoryWatch {
    path: PathBuf,
    files: usize,
}

#[derive(Default)]
struct WatchSet {
    files: WatchedFiles,
    directories: HashMap<PathBuf, DirectoryWatch>,
}

struct WatchCore {
    watcher: Option<RecommendedWatcher>,
    files: Arc<Mutex<WatchedFiles>>,
    directories: HashMap<PathBuf, DirectoryWatch>,
    worker: Option<JoinHandle<()>>,
}

#[tauri::command]
pub fn editor_watch_set(
    app: tauri::AppHandle,
    state: tauri::State<'_, EditorWatch>,
    paths: Vec<String>,
) -> Result<(), String> {
    state.set_paths(paths, move |payload| {
        if let Err(error) = app.emit("editor-files-changed", payload) {
            eprintln!("[editor-watch] could not emit changes: {error}");
        }
    })
}

impl EditorWatch {
    fn set_paths(
        &self,
        paths: Vec<String>,
        emit: impl Fn(ChangedFiles) + Send + 'static,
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
        if slot.is_none() && nonempty {
            *slot = Some(WatchCore::new(emit)?);
        }
        if let Some(core) = slot.as_mut() {
            if let Err(error) = core.set_paths(desired) {
                // FSEvents can stop its previous stream before an update fails.
                // Discard the backend so even an unchanged retry reattaches it.
                *slot = None;
                return Err(error);
            }
        }
        Ok(())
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
    fn new(emit: impl Fn(ChangedFiles) + Send + 'static) -> Result<Self, String> {
        let files = Arc::new(Mutex::new(WatchedFiles::new()));
        let (sender, receiver) = mpsc::channel();
        let watcher = RecommendedWatcher::new(
            move |event: notify::Result<Event>| match event {
                Ok(event) => {
                    let _ = sender.send(event);
                }
                Err(error) => eprintln!("[editor-watch] {error}"),
            },
            Config::default()
                .with_fsevent_latency(DEBOUNCE)
                // Rereading a changed file must not trigger another change.
                .with_event_kinds(EventKindMask::CORE | EventKindMask::ACCESS_CLOSE),
        )
        .map_err(|error| error.to_string())?;
        let worker_files = Arc::clone(&files);
        let worker = thread::Builder::new()
            .name("editor-watch".into())
            .spawn(move || emit_changes(receiver, worker_files, emit))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            watcher: Some(watcher),
            files,
            directories: HashMap::new(),
            worker: Some(worker),
        })
    }

    fn set_paths(&mut self, desired: WatchSet) -> Result<(), String> {
        let WatchSet { files, directories } = desired;

        // The native callback only queues events, so holding this lock while
        // changing watches makes the replacement atomic for the emit thread.
        let mut current = self.files.lock().map_err(|error| error.to_string())?;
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
        *current = files;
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
            let key = comparison_key(&parent.join(name));
            if !desired.files.contains_key(&key) {
                desired
                    .directories
                    .entry(comparison_key(&parent))
                    .or_insert_with(|| DirectoryWatch {
                        path: parent,
                        files: 0,
                    })
                    .files += 1;
            }
            desired.files.entry(key).or_default().insert(original);
        }
        Ok(desired)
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

fn collect_matches(event: Event, files: &Mutex<WatchedFiles>, pending: &mut HashSet<PathBuf>) {
    let files = files.lock().unwrap_or_else(|error| error.into_inner());
    for path in event.paths {
        let key = file_key(&path);
        if files.contains_key(&key) {
            pending.insert(key);
        }
    }
}

fn emit_pending(
    files: &Mutex<WatchedFiles>,
    pending: HashSet<PathBuf>,
    emit: &impl Fn(ChangedFiles),
) {
    let paths: BTreeSet<String> = {
        let files = files.lock().unwrap_or_else(|error| error.into_inner());
        pending
            .into_iter()
            .filter_map(|key| files.get(&key))
            .flatten()
            .cloned()
            .collect()
    };
    if !paths.is_empty() {
        emit(ChangedFiles {
            paths: paths.into_iter().collect(),
        });
    }
}

fn emit_changes(
    receiver: mpsc::Receiver<Event>,
    files: Arc<Mutex<WatchedFiles>>,
    emit: impl Fn(ChangedFiles),
) {
    while let Ok(event) = receiver.recv() {
        let mut pending = HashSet::new();
        collect_matches(event, &files, &mut pending);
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
                Ok(event) => collect_matches(event, &files, &mut pending),
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    emit_pending(&files, pending, &emit);
                    return;
                }
            }
        }
        emit_pending(&files, pending, &emit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
                vec![dir.0.join("absent/file.txt").to_string_lossy().into_owned()],
                |_| {},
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
            assert!(state.set_paths(vec![root], |_| {}).is_err());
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
        state.set_paths(vec![], |_| {}).unwrap();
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
            .set_paths(vec![], |_| panic!("empty set emitted"))
            .unwrap();
        assert!(state.core.lock().unwrap().is_none());
        assert!(state.set_paths(vec!["unused".into(); 257], |_| {}).is_err());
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
        let files = Arc::new(Mutex::new(HashMap::from([(
            file_key(&path),
            BTreeSet::from([original.clone()]),
        )])));
        let (events, receiver) = mpsc::channel();
        let (emitted, changes) = mpsc::channel();
        let worker = thread::spawn(move || {
            emit_changes(receiver, files, move |payload| {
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
            .set_paths(vec![original.clone()], move |payload| {
                sender.send(payload).unwrap();
            })
            .unwrap();
        state.set_paths(vec![original.clone()], |_| {}).unwrap();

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

        state.set_paths(vec![], |_| {}).unwrap();
        while changes.try_recv().is_ok() {}
        std::fs::write(&file, "closed").unwrap();
        std::fs::write(&sibling, "still unwatched").unwrap();
        assert!(changes.recv_timeout(Duration::from_millis(200)).is_err());
    }
}
