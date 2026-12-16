use std::path::Path;
use std::process::Command;

use regex::Regex;

const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_FILES: usize = 200;
const MAX_TOTAL_BYTES: u64 = 50 * 1024 * 1024;
const WORKTREE_INCLUDE: &str = ".worktreeinclude";
const DEFAULT_IGNORED_DIR_PREFIXES: &[&str] = &["node_modules/", "target/", "dist/", ".venv/"];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct SeedReport {
    pub copied: Vec<String>,
    pub skipped: Vec<(String, String)>,
}

/// Copy git-ignored untracked setup files from `main` into `target`.
pub(crate) fn seed_ignored_files(main: &Path, target: &Path) -> SeedReport {
    let mut report = SeedReport::default();
    let include_path = main.join(WORKTREE_INCLUDE);
    let custom_include = include_path.is_file();
    let patterns = if custom_include {
        match std::fs::read_to_string(&include_path) {
            Ok(text) => Some(parse_worktreeinclude(&text)),
            Err(error) => {
                warn_skip(
                    &mut report,
                    WORKTREE_INCLUDE,
                    format!("could not read .worktreeinclude: {error}"),
                );
                Some(Vec::new())
            }
        }
    } else {
        None
    };

    let pathspecs = seed_pathspecs(custom_include, patterns.as_deref());
    if custom_include && pathspecs.is_empty() {
        return report;
    }
    let candidates = match ignored_untracked_files(main, &pathspecs) {
        Ok(paths) => paths,
        Err(error) => {
            warn_skip(&mut report, "<listing>", error);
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
        if skip_under_default_ignored_dir(&rel, custom_include, patterns.as_deref()) {
            continue;
        }
        if !path_selected(&rel, custom_include, patterns.as_deref()) {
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

fn seed_pathspecs(custom_include: bool, patterns: Option<&[WorktreePattern]>) -> Vec<String> {
    if custom_include {
        patterns
            .map(|rules| {
                rules
                    .iter()
                    .filter(|pattern| !pattern.negated)
                    .map(|pattern| pattern.pathspec())
                    .collect()
            })
            .unwrap_or_default()
    } else {
        vec![
            ":(glob).env".into(),
            ":(glob)**/.env".into(),
            ":(glob)**/.env.*".into(),
        ]
    }
}

impl WorktreePattern {
    fn pathspec(&self) -> String {
        let glob = &self.glob;
        if self.anchored || self.has_slash {
            format!(":(glob){glob}")
        } else {
            format!(":(glob)**/{glob}")
        }
    }
}

fn skip_under_default_ignored_dir(
    rel: &str,
    custom_include: bool,
    patterns: Option<&[WorktreePattern]>,
) -> bool {
    DEFAULT_IGNORED_DIR_PREFIXES.iter().any(|prefix| {
        if !rel.starts_with(prefix) {
            return false;
        }
        if custom_include {
            let Some(rules) = patterns else {
                return true;
            };
            return !worktreeinclude_selects(rel, rules);
        }
        true
    })
}

fn path_selected(rel: &str, custom_include: bool, patterns: Option<&[WorktreePattern]>) -> bool {
    if custom_include {
        patterns.is_some_and(|rules| worktreeinclude_selects(rel, rules))
    } else {
        matches_default_env_pattern(rel)
    }
}

fn matches_default_env_pattern(rel: &str) -> bool {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    if name == ".env" {
        return true;
    }
    if let Some(suffix) = name.strip_prefix(".env.") {
        return !matches!(suffix, "example" | "sample" | "template");
    }
    false
}

#[derive(Clone, Debug)]
struct WorktreePattern {
    negated: bool,
    anchored: bool,
    has_slash: bool,
    glob: String,
    regex: Option<Regex>,
}

fn parse_worktreeinclude(text: &str) -> Vec<WorktreePattern> {
    let mut patterns = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let negated = line.starts_with('!');
        let line = if negated { line.trim_start_matches('!') } else { line };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let anchored = line.starts_with('/');
        let has_slash = line.contains('/');
        let glob = if anchored {
            line.trim_start_matches('/').to_owned()
        } else {
            line.to_owned()
        };
        let glob = glob.trim_end_matches('/').to_owned();
        let regex = glob_to_regex(&glob).ok();
        patterns.push(WorktreePattern {
            negated,
            anchored,
            has_slash,
            glob,
            regex,
        });
    }
    patterns
}

fn worktreeinclude_selects(rel: &str, patterns: &[WorktreePattern]) -> bool {
    let rel = rel.trim_start_matches("./");
    let mut selected = false;
    for pattern in patterns {
        if pattern_matches(rel, pattern) {
            selected = !pattern.negated;
        }
    }
    selected
}

fn pattern_matches(rel: &str, pattern: &WorktreePattern) -> bool {
    if pattern.anchored || pattern.has_slash {
        return glob_match(pattern, rel);
    }
    glob_match(pattern, rel.rsplit('/').next().unwrap_or(rel)) || glob_match(pattern, rel)
}

fn glob_match(pattern: &WorktreePattern, text: &str) -> bool {
    pattern
        .regex
        .as_ref()
        .is_some_and(|re| re.is_match(text))
}

fn glob_to_regex(glob: &str) -> Result<Regex, regex::Error> {
    let mut re = String::from("^");
    let mut chars = glob.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '*' => {
                if chars.peek() == Some(&'*') {
                    chars.next();
                    re.push_str(".*");
                } else {
                    re.push_str("[^/]*");
                }
            }
            '?' => re.push_str("[^/]"),
            c if ".+^${}()|[]\\".contains(c) => {
                re.push('\\');
                re.push(c);
            }
            c => re.push(c),
        }
    }
    re.push('$');
    Regex::new(&re)
}

/// List ignored untracked paths without walking inside ignored directories.
///
/// List ignored untracked files via `git ls-files` constrained to [`seed_pathspecs`].
///
/// Pathspecs keep Git from walking huge ignored trees such as `node_modules/`.
/// [`skip_under_default_ignored_dir`] is a second line of defense for custom
/// `.worktreeinclude` rules that still match under those directories.
fn ignored_untracked_files(main: &Path, pathspecs: &[String]) -> Result<Vec<String>, String> {
    let mut args = vec![
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--",
    ];
    let spec_refs: Vec<&str> = pathspecs.iter().map(String::as_str).collect();
    args.extend(spec_refs.iter().copied());
    let output = git_output(main, &args)?;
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
    paths.sort_unstable();
    paths.dedup();
    Ok(paths)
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
    std::fs::copy(from, to).map_err(|e| e.to_string())?;
    std::fs::set_permissions(to, meta.permissions()).map_err(|e| e.to_string())?;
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
