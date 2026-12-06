//! Durable turn history and the Git snapshot helpers shared by review and rewind.
use super::turn::resolve_turn_path;
use super::*;
use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TurnSummary {
    pub turn_id: String,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
    pub cwd: String,
    pub head: Option<String>,
    pub files: usize,
    pub additions: i64,
    pub deletions: i64,
    pub error: Option<String>,
    pub active: bool,
    pub rewindable: bool,
}

impl CheckpointStore {
    pub(super) fn turns(&self, session_id: &str) -> Result<Vec<TurnSummary>, String> {
        validate_id(session_id, "session")?;
        let dir = self.session_dir(session_id);
        let mut recorded = Vec::new();
        let history = dir.join("turns");
        if history.exists() {
            for entry in std::fs::read_dir(history).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                if entry.path().extension().is_none_or(|ext| ext != "json") {
                    continue;
                }
                let saved: SavedTurn = read_json(&entry.path())?;
                validate_id(&saved.turn.id, "turn")?;
                let modified = entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .map_err(|e| e.to_string())?;
                recorded.push((saved, modified, Some(entry.path())));
            }
        }
        if let Some(review) = read_review(&dir)? {
            if let Some(turn) = review.active {
                validate_id(&turn.id, "turn")?;
                // An interrupted finish can leave the same turn in both places.
                recorded.retain(|(saved, _, _)| saved.turn.id != turn.id);
                let modified = std::fs::metadata(dir.join("turn-review.json"))
                    .and_then(|meta| meta.modified())
                    .map_err(|e| e.to_string())?;
                recorded.push((
                    SavedTurn {
                        cwd: review.cwd,
                        repo: review.repo,
                        turn,
                        stats: None,
                    },
                    modified,
                    None,
                ));
            }
        }
        recorded.sort_by(|(a, am, _), (b, bm, _)| {
            (
                a.turn.started_at.is_none(),
                a.turn.started_at,
                am,
                &a.turn.id,
            )
                .cmp(&(
                    b.turn.started_at.is_none(),
                    b.turn.started_at,
                    bm,
                    &b.turn.id,
                ))
        });
        recorded
            .into_iter()
            .map(|(mut saved, _, path)| {
                let finished = saved.turn.before.is_some() && saved.turn.after.is_some();
                // A merged chat's worktree is gone: its turns stay listed (with
                // cached counts) but can't be read or rewound any more.
                let gone = !Path::new(&saved.cwd).is_dir();
                let stats = match saved.stats {
                    Some(stats) => stats,
                    None if finished && !gone => {
                        let files =
                            self.history_changes(session_id, Path::new(&saved.cwd), &saved.turn)?;
                        let stats = TurnStats {
                            files: files.len(),
                            additions: files.iter().map(|file| file.additions).sum(),
                            deletions: files.iter().map(|file| file.deletions).sum(),
                        };
                        if let Some(path) = path {
                            saved.stats = Some(stats);
                            // Only a cache: a failed write just costs a diff next time.
                            if let Err(error) = write_json(&path, &saved) {
                                eprintln!("checkpoint: could not cache turn stats: {error}");
                            }
                        }
                        stats
                    }
                    None => TurnStats {
                        files: 0,
                        additions: 0,
                        deletions: 0,
                    },
                };
                let turn = saved.turn;
                Ok(TurnSummary {
                    turn_id: turn.id,
                    started_at: turn.started_at,
                    finished_at: turn.finished_at,
                    cwd: saved.cwd,
                    head: turn.head,
                    files: stats.files,
                    additions: stats.additions,
                    deletions: stats.deletions,
                    active: turn.after.is_none(),
                    rewindable: !gone && turn.before.is_some() && turn.error.is_none(),
                    error: turn.error,
                })
            })
            .collect()
    }

    pub(super) fn saved_turn(&self, session_id: &str, turn_id: &str) -> Result<SavedTurn, String> {
        validate_id(session_id, "session")?;
        validate_id(turn_id, "turn")?;
        let dir = self.session_dir(session_id);
        if let Some(review) = read_review(&dir)? {
            if let Some(turn) = review.active.filter(|turn| turn.id == turn_id) {
                return Ok(SavedTurn {
                    cwd: review.cwd,
                    repo: review.repo,
                    turn,
                    stats: None,
                });
            }
        }
        let saved: SavedTurn = read_json(&dir.join("turns").join(format!("{turn_id}.json")))?;
        if saved.turn.id != turn_id {
            return Err("The saved turn does not match the requested turn.".into());
        }
        Ok(saved)
    }

    pub(super) fn turn_baseline(
        &self,
        session_id: &str,
        turn: &RecordedTurn,
    ) -> Result<Option<String>, String> {
        if let Some(previous) = &turn.continued_from {
            validate_id(previous, "turn")?;
            let path = self
                .session_dir(session_id)
                .join("turns")
                .join(format!("{previous}.json"));
            if path.try_exists().map_err(|e| e.to_string())? {
                if let Some(after) = self.saved_turn(session_id, previous)?.turn.after {
                    return Ok(Some(after));
                }
            }
        }
        Ok(turn.before.clone())
    }

    fn history_changes(
        &self,
        session_id: &str,
        root: &Path,
        turn: &RecordedTurn,
    ) -> Result<Vec<Change>, String> {
        // The review card keeps the interrupted baseline and edit evidence;
        // history counts only the work done after this continuation began.
        let mut turn = turn.clone();
        turn.before = self.turn_baseline(session_id, &turn)?;
        changes(root, &turn)
    }

    pub(super) fn history_diff(
        &self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<CheckpointStatus, String> {
        let saved = self.saved_turn(session_id, turn_id)?;
        let root = existing_root(&saved.cwd)?;
        let files = self
            .history_changes(session_id, root, &saved.turn)?
            .into_iter()
            .map(|change| CheckpointFile {
                path: path_to_js(&root.join(&change.relative)),
                relative: change.relative,
                status: change.status,
                additions: change.additions,
                deletions: change.deletions,
                exact: true,
                undoable: false,
            })
            .collect();
        Ok(CheckpointStatus { files })
    }

    pub(super) fn history_file_diff(
        &self,
        session_id: &str,
        turn_id: &str,
        relative: &str,
    ) -> Result<CheckpointFileDiff, String> {
        let saved = self.saved_turn(session_id, turn_id)?;
        let root = existing_root(&saved.cwd)?;
        let relative = resolve_turn_path(relative)?;
        let change = self
            .history_changes(session_id, root, &saved.turn)?
            .into_iter()
            .find(|change| change.relative == relative)
            .ok_or("This file did not change during the recorded turn.")?;
        let original = read_blob(root, change.before.as_ref())?;
        let current = read_blob(root, change.after.as_ref())?;
        let too_large =
            matches!(original, FileState::Skipped) || matches!(current, FileState::Skipped);
        let binary = state_is_binary(&original) || state_is_binary(&current);
        let (original, current) = if too_large || binary {
            (String::new(), String::new())
        } else {
            (state_text(original), state_text(current))
        };
        Ok(CheckpointFileDiff {
            path: path_to_js(&root.join(&relative)),
            relative,
            status: change.status,
            original,
            current,
            binary,
            too_large,
        })
    }
}

pub(super) fn unix_ms() -> Result<u64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis()
        .try_into()
        .map_err(|_| "The system time is out of range.".into())
}

pub(super) fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    let bytes =
        std::fs::read(path).map_err(|e| format!("Could not read checkpoint metadata: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("Could not read checkpoint metadata: {e}"))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RecordedTurn {
    pub(super) id: String,
    pub(super) before: Option<String>,
    pub(super) after: Option<String>,
    pub(super) head: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) continued_from: Option<String>,
    #[serde(default)]
    pub(super) started_at: Option<u64>,
    #[serde(default)]
    pub(super) finished_at: Option<u64>,
    pub(super) shared: bool,
    pub(super) error: Option<String>,
    #[serde(default)]
    pub(super) dismissed: BTreeSet<String>,
    /// Files reported by this session's successful structured edit tools.
    /// Older shared snapshots have no attribution evidence and stay out of the card.
    #[serde(default)]
    pub(super) edited: BTreeSet<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct TurnReview {
    pub(super) cwd: String,
    pub(super) repo: String,
    pub(super) active: Option<RecordedTurn>,
    pub(super) latest: Option<RecordedTurn>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct SavedTurn {
    pub(super) cwd: String,
    pub(super) repo: String,
    pub(super) turn: RecordedTurn,
    /// Diff counts of a finished turn, worked out once by the first listing so
    /// later listings stay cheap however long the chat gets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) stats: Option<TurnStats>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(super) struct TurnStats {
    pub(super) files: usize,
    pub(super) additions: i64,
    pub(super) deletions: i64,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Blob {
    pub(super) mode: String,
    pub(super) oid: String,
}

pub(super) struct Change {
    pub(super) relative: String,
    pub(super) before: Option<Blob>,
    pub(super) after: Option<Blob>,
    pub(super) status: String,
    pub(super) additions: i64,
    pub(super) deletions: i64,
}

pub(super) fn git_command(root: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    command
        .args(["--no-pager", "-C"])
        .arg(root)
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("PATH", crate::harness::gui_search_path());
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
    ] {
        command.env_remove(name);
    }
    command
}

pub(super) fn checked_output(command: &mut Command) -> Result<Vec<u8>, String> {
    let output = command.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(output.stdout)
}

pub(super) fn run_git(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    checked_output(&mut git_command(root, args))
}

struct PrivateIndex(PathBuf);
impl Drop for PrivateIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let _ = std::fs::remove_file(self.0.with_extension("lock"));
    }
}

/// Copies the repository's index to `index`. False when it can't be found or
/// copied; the caller then builds the private index from HEAD alone.
pub(super) fn seed_private_index(root: &Path, index: &Path) -> bool {
    let Ok(bytes) = run_git(root, &["rev-parse", "--git-path", "index"]) else {
        return false;
    };
    let Ok(path) = String::from_utf8(bytes) else {
        return false;
    };
    // Relative paths are relative to `root`, where Git ran.
    std::fs::copy(root.join(path.trim_end_matches(['\r', '\n'])), index).is_ok()
}

/// True when the repository's index marks any file assume-unchanged
/// (lowercase tag) or skip-worktree (`S`), or can't be read. A copied index
/// keeps those marks, so `add -A` would record HEAD's bytes for such a file
/// instead of what is on disk.
pub(super) fn index_hides_files(root: &Path) -> bool {
    let Ok(listing) = run_git(root, &["ls-files", "-v", "-z"]) else {
        return true;
    };
    listing
        .split(|byte| *byte == 0)
        .filter_map(|entry| entry.first())
        .any(|tag| tag.is_ascii_lowercase() || *tag == b'S')
}

pub(super) fn capture_workspace(root: &Path, reference: &str) -> Result<String, String> {
    if run_git(root, &["config", "--bool", "core.sparseCheckout"])
        .ok()
        .is_some_and(|bytes| bytes.starts_with(b"true"))
    {
        return Err("Workspace checkpoints are unavailable for sparse checkouts".into());
    }
    let index = PrivateIndex(
        std::env::temp_dir().join(format!("monocode-checkpoint-{}", uuid::Uuid::new_v4())),
    );
    let run = |args: &[&str]| {
        checked_output(
            git_command(root, args)
                .env("GIT_INDEX_FILE", &index.0)
                .env("GIT_AUTHOR_NAME", "MonoCode")
                .env("GIT_AUTHOR_EMAIL", "checkpoint@monocode.local")
                .env("GIT_COMMITTER_NAME", "MonoCode")
                .env("GIT_COMMITTER_EMAIL", "checkpoint@monocode.local"),
        )
    };
    let head = run_git(root, &["rev-parse", "--verify", "HEAD"])
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_string());
    if head.is_some() {
        // Starting from the repository's own index keeps Git's file stats, so
        // `add -A` hashes only changed files (about 20 ms instead of 400 ms on
        // a mid-sized repo). `--reset` still makes the entries match HEAD.
        // Files the user hid from Git take the slower path from HEAD alone.
        let seeded = !index_hides_files(root)
            && seed_private_index(root, &index.0)
            && run(&["read-tree", "--reset", "HEAD"]).is_ok();
        if !seeded {
            let _ = std::fs::remove_file(&index.0);
            run(&["read-tree", "HEAD"])?;
        }
    } else {
        run(&["read-tree", "--empty"])?;
    }
    let durable = [
        "-c",
        "core.fsync=objects,reference",
        "-c",
        "core.fsyncMethod=fsync",
    ];
    run(&[durable.as_slice(), &["add", "-A", "--", "."]].concat())?;
    let tree = String::from_utf8(run(&[durable.as_slice(), &["write-tree"]].concat())?)
        .map_err(|e| e.to_string())?;
    let mut commit_args = durable.to_vec();
    commit_args.extend([
        "commit-tree",
        tree.trim(),
        "-m",
        "MonoCode workspace checkpoint",
    ]);
    // Pin the real commit as well as the file tree, so rewinding a branch cannot
    // make the HEAD needed by a future undo eligible for Git garbage collection.
    if let Some(head) = head.as_deref() {
        commit_args.extend(["-p", head]);
    }
    let commit = String::from_utf8(run(&commit_args)?).map_err(|e| e.to_string())?;
    run(&[
        durable.as_slice(),
        &["update-ref", reference, commit.trim()],
    ]
    .concat())?;
    Ok(commit.trim().to_string())
}

pub(super) fn changes(root: &Path, turn: &RecordedTurn) -> Result<Vec<Change>, String> {
    let before = turn.before.as_deref().ok_or("Missing turn baseline")?;
    let after = turn.after.as_deref().ok_or("Missing turn result")?;
    let args = [
        "diff",
        "--relative",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--no-abbrev",
        "-z",
    ];
    let raw = run_git(
        root,
        &[args.as_slice(), &["--raw", before, after, "--", "."]].concat(),
    )?;
    let numstat = run_git(
        root,
        &[args.as_slice(), &["--numstat", before, after, "--", "."]].concat(),
    )?;
    let mut stats = BTreeMap::new();
    for row in numstat
        .split(|byte| *byte == 0)
        .filter(|row| !row.is_empty())
    {
        let mut fields = row.splitn(3, |byte| *byte == b'\t');
        let additions = fields.next().ok_or("Invalid checkpoint line counts")?;
        let deletions = fields.next().ok_or("Invalid checkpoint line counts")?;
        let path = fields.next().ok_or("Invalid checkpoint path")?;
        let count = |bytes: &[u8]| -> Result<i64, String> {
            if bytes == b"-" {
                return Ok(0);
            }
            String::from_utf8_lossy(bytes)
                .parse()
                .map_err(|_| "Invalid checkpoint line counts".into())
        };
        stats.insert(path.to_vec(), (count(additions)?, count(deletions)?));
    }
    let mut records = raw.split(|byte| *byte == 0).filter(|row| !row.is_empty());
    let mut out = Vec::new();
    while let Some(header) = records.next() {
        let path = records.next().ok_or("Invalid checkpoint path")?;
        let fields: Vec<_> = std::str::from_utf8(header)
            .map_err(|e| e.to_string())?
            .split_whitespace()
            .collect();
        if fields.len() != 5 || !fields[0].starts_with(':') {
            return Err("Invalid checkpoint file status".into());
        }
        let blob = |mode: &str, oid: &str| {
            (mode != "000000").then(|| Blob {
                mode: mode.into(),
                oid: oid.into(),
            })
        };
        let (additions, deletions) = stats.remove(path).ok_or("Missing checkpoint line counts")?;
        out.push(Change {
            relative: String::from_utf8(path.to_vec()).map_err(|e| e.to_string())?,
            before: blob(&fields[0][1..], fields[2]),
            after: blob(fields[1], fields[3]),
            status: match fields[4] {
                "A" => "added",
                "D" => "deleted",
                _ => "modified",
            }
            .into(),
            additions,
            deletions,
        });
    }
    out.sort_by(|a, b| a.relative.cmp(&b.relative));
    Ok(out)
}

pub(super) fn read_blob(root: &Path, blob: Option<&Blob>) -> Result<FileState, String> {
    let Some(blob) = blob else {
        return Ok(FileState::Missing);
    };
    if blob.mode == "160000" {
        return Ok(FileState::Contents(
            format!("Subproject commit {}\n", blob.oid).into_bytes(),
        ));
    }
    let size = run_git(root, &["cat-file", "-s", &blob.oid])?;
    let size: u64 = String::from_utf8_lossy(&size)
        .trim()
        .parse()
        .map_err(|_| "Invalid checkpoint blob size")?;
    if size > MAX_TEXT_FILE_BYTES {
        return Ok(FileState::Skipped);
    }
    Ok(FileState::Contents(run_git(
        root,
        &["cat-file", "blob", &blob.oid],
    )?))
}

pub(super) fn read_review(dir: &Path) -> Result<Option<TurnReview>, String> {
    match std::fs::read(dir.join("turn-review.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| e.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub(super) fn write_review(dir: &Path, review: &TurnReview) -> Result<(), String> {
    write_json(&dir.join("turn-review.json"), review)
}

pub(super) fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid checkpoint metadata path")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    let mut file = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec(value).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    std::fs::rename(tmp, path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    std::fs::File::open(parent)
        .and_then(|dir| dir.sync_all())
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The folder a turn ran in, or a clear error once it is gone (a merged
/// chat's worktree is removed with it).
fn existing_root(cwd: &str) -> Result<&Path, String> {
    let root = Path::new(cwd);
    if root.is_dir() {
        Ok(root)
    } else {
        Err("This turn ran in a worktree that has since been removed, so its changes can't be shown.".into())
    }
}
