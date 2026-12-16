use std::collections::HashSet;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_FILES: usize = 200;
const MAX_TOTAL_BYTES: u64 = 50 * 1024 * 1024;
const WORKTREE_INCLUDE: &str = ".worktreeinclude";

// Git's glob pathspecs match at the root and below it without a pattern file.
const DEFAULT_SEED_PATHSPECS: &[&str] = &[
    ":(glob)**/.env",
    ":(glob)**/.env.*",
    ":(glob,exclude)**/.env.example",
    ":(glob,exclude)**/.env.sample",
    ":(glob,exclude)**/.env.template",
    ":(glob,exclude)**/node_modules/**",
    ":(glob,exclude)**/target/**",
    ":(glob,exclude)**/dist/**",
    ":(glob,exclude)**/build/**",
    ":(glob,exclude)**/.venv/**",
];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct SeedReport {
    pub copied: Vec<String>,
    pub skipped: Vec<(String, String)>,
}

/// Copy git-ignored untracked setup files from `main` into `target`.
pub(crate) fn seed_ignored_files(main: &Path, target: &Path) -> SeedReport {
    let mut report = SeedReport::default();
    let include_path = main.join(WORKTREE_INCLUDE);
    let candidates = if include_path.is_file() {
        let text = match std::fs::read_to_string(&include_path) {
            Ok(text) => text,
            Err(error) => {
                warn_skip(
                    &mut report,
                    WORKTREE_INCLUDE,
                    format!("could not read .worktreeinclude: {error}"),
                );
                return report;
            }
        };
        let pathspecs = include_pathspecs(&text);
        if pathspecs.is_empty() {
            return report;
        }
        let specs: Vec<_> = pathspecs.iter().map(String::as_str).collect();
        ignored_untracked_files(main, Some(&include_path), &specs)
    } else {
        ignored_untracked_files(main, None, DEFAULT_SEED_PATHSPECS)
    };
    let mut candidates = match candidates {
        Ok(paths) => paths,
        Err(error) => {
            warn_skip(&mut report, "<listing>", error);
            return report;
        }
    };

    // A path beyond a symlink makes Git reject the entire check-ignore batch.
    // Recheck both paths immediately before copying as well.
    candidates.retain(|rel| {
        if path_contains_symlink(target, rel) {
            warn_skip(&mut report, rel, "symbolic link in path");
            return false;
        }
        true
    });
    let ignored_in_target = match paths_ignored_in_target(target, &candidates) {
        Ok(set) => set,
        Err(error) => {
            warn_skip(&mut report, "<check-ignore>", error);
            return report;
        }
    };

    let mut total_bytes = 0u64;
    for rel in candidates {
        if report.copied.len() >= MAX_FILES {
            warn_skip(
                &mut report,
                rel.clone(),
                format!("stopped after {MAX_FILES} copied files"),
            );
            break;
        }
        if !ignored_in_target.contains(&rel) {
            warn_skip(
                &mut report,
                rel,
                "not ignored in target worktree (would not be excluded from git add)",
            );
            continue;
        }
        if path_contains_symlink(main, &rel) || path_contains_symlink(target, &rel) {
            warn_skip(&mut report, rel, "symbolic link in path");
            continue;
        }
        let from = main.join(&rel);
        let to = target.join(&rel);
        if to.exists() {
            warn_skip(&mut report, rel, "already exists in target");
            continue;
        }
        let meta = match std::fs::symlink_metadata(&from) {
            Ok(meta) => meta,
            Err(error) => {
                warn_skip(&mut report, rel, error.to_string());
                continue;
            }
        };
        if meta.file_type().is_symlink() {
            warn_skip(&mut report, rel, "symbolic link");
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let len = meta.len();
        if len > MAX_FILE_BYTES {
            warn_skip(
                &mut report,
                rel,
                format!("file exceeds {} byte limit", MAX_FILE_BYTES),
            );
            continue;
        }
        if total_bytes.saturating_add(len) > MAX_TOTAL_BYTES {
            warn_skip(
                &mut report,
                rel,
                format!("stopped after {} total bytes", MAX_TOTAL_BYTES),
            );
            break;
        }
        match copy_regular_file(&from, &to, &meta) {
            Ok(()) => {
                total_bytes += len;
                report.copied.push(rel);
            }
            Err(error) => warn_skip(&mut report, rel, error),
        }
    }

    report
}

fn warn_skip(report: &mut SeedReport, path: impl Into<String>, reason: impl AsRef<str>) {
    let path = path.into();
    let reason = reason.as_ref().to_string();
    eprintln!("worktree seed: skipped {path}: {reason}");
    report.skipped.push((path, reason));
}

// Only narrow the search with positive rules. Git applies the full file below.
fn include_pathspecs(text: &str) -> Vec<String> {
    let mut specs = Vec::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with(['#', '!']) {
            continue;
        }
        // A trailing slash means directory, but doesn't anchor the pattern.
        let pattern = line.trim_end_matches('/');
        let prefix = if pattern.contains('/') { "" } else { "**/" };
        let glob = pattern.trim_start_matches('/');
        if line.ends_with('/') {
            specs.push(format!(":(glob){prefix}{glob}/**"));
        } else {
            // `config` may name a file or a directory: list both, and let the
            // pattern file decide.
            specs.push(format!(":(glob){prefix}{glob}"));
            if !glob.ends_with("**") {
                specs.push(format!(":(glob){prefix}{glob}/**"));
            }
        }
    }
    specs
}

/// List ignored untracked files matching seed rules via Git's ignore engine.
///
/// Defaults are fully expressed by pathspecs. Custom rules also need Git's
/// ignore engine to apply ordered patterns and negations from .worktreeinclude.
fn ignored_untracked_files(
    main: &Path,
    pattern_file: Option<&Path>,
    pathspecs: &[&str],
) -> Result<Vec<String>, String> {
    let mut paths = list_ignored_untracked(main, None, pathspecs)?;
    if let Some(file) = pattern_file {
        let selected: HashSet<_> = list_ignored_untracked(main, Some(file), pathspecs)?
            .into_iter()
            .collect();
        paths.retain(|path| selected.contains(path));
    }
    paths.sort_unstable();
    paths.dedup();
    Ok(paths)
}

fn list_ignored_untracked(
    repo: &Path,
    exclude_from: Option<&Path>,
    pathspecs: &[&str],
) -> Result<Vec<String>, String> {
    let mut args = vec!["ls-files", "-z", "--others", "--ignored"];
    if let Some(file) = exclude_from {
        args.push("--exclude-from");
        args.push(
            file.to_str()
                .ok_or_else(|| "pattern file path is not valid UTF-8".to_owned())?,
        );
    } else {
        args.push("--exclude-standard");
    }
    args.push("--");
    args.extend_from_slice(pathspecs);
    let output = git_output(repo, &args)?;
    parse_nul_paths(&output)
}

fn parse_nul_paths(output: &[u8]) -> Result<Vec<String>, String> {
    let mut paths = Vec::new();
    for field in output.split(|byte| *byte == 0) {
        if field.is_empty() {
            continue;
        }
        let rel = String::from_utf8_lossy(field);
        if rel.ends_with('/') {
            continue;
        }
        paths.push(rel.into_owned());
    }
    Ok(paths)
}

/// Returns the subset of `paths` that `git check-ignore` reports as ignored in `target`.
fn paths_ignored_in_target(target: &Path, paths: &[String]) -> Result<HashSet<String>, String> {
    let mut ignored = HashSet::new();
    if paths.is_empty() {
        return Ok(ignored);
    }
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    command
        .arg("-C")
        .arg(target)
        .arg("check-ignore")
        .arg("-z")
        .arg("--stdin")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("PATH", crate::harness::cached_gui_search_path());
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("check-ignore stdin unavailable")?;
    // Git writes matches as it reads. Drain stdout concurrently so neither
    // pipe can block the other when a batch is larger than the pipe buffers.
    let (output, written) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || -> std::io::Result<()> {
            for path in paths {
                stdin.write_all(path.as_bytes())?;
                stdin.write_all(&[0])?;
            }
            Ok(())
        });
        (child.wait_with_output(), writer.join())
    });
    let output = output.map_err(|e| e.to_string())?;
    match output.status.code() {
        Some(0) | Some(1) => {}
        _ => {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
    }
    written
        .map_err(|_| "check-ignore writer panicked")?
        .map_err(|e| e.to_string())?;
    for field in output.stdout.split(|byte| *byte == 0) {
        if field.is_empty() {
            continue;
        }
        ignored.insert(String::from_utf8_lossy(field).into_owned());
    }
    Ok(ignored)
}

fn git_output(repo: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    let output = command
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("PATH", crate::harness::cached_gui_search_path())
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(output.stdout)
}

fn copy_regular_file(from: &Path, to: &Path, meta: &std::fs::Metadata) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // create_new: never truncate or follow a file that appeared after the
    // existence check (O_EXCL also refuses a symlink in its place).
    let mut source = std::fs::File::open(from).map_err(|e| e.to_string())?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    // Private until the copy is done: secrets never sit world-readable.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut dest = options.open(to).map_err(|e| e.to_string())?;
    std::io::copy(&mut source, &mut dest).map_err(|e| e.to_string())?;
    dest.set_permissions(meta.permissions())
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn path_contains_symlink(root: &Path, relative: &str) -> bool {
    let mut current = root.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() {
            continue;
        }
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => return true,
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
            Err(_) => return true,
        }
    }
    false
}
