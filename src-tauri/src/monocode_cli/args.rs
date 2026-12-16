use super::{CliError, SETTING_KEYS, SUPPORTED_PROVIDERS};

const TIMEOUT_DEFAULT: u64 = 600;
const LIMIT_DEFAULT: usize = 6;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invocation {
    pub json: bool,
    pub command: Command,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    Help(Option<String>),
    ProjectsList,
    ProjectsCreate {
        name: Option<String>,
        parent: Option<String>,
        path: Option<String>,
    },
    ProjectsShow {
        project: String,
    },
    SessionsList {
        project: Option<String>,
    },
    SessionsStart {
        project: String,
        prompt: String,
        harness: Option<String>,
        model: Option<String>,
        mode: Option<String>,
        title: Option<String>,
        wait: bool,
        timeout_secs: u64,
    },
    SessionsSend {
        session: String,
        prompt: String,
        wait: bool,
        timeout_secs: u64,
    },
    SessionsStop {
        session: String,
    },
    SessionsShow {
        session: String,
        limit: usize,
    },
    SettingsGet {
        key: Option<String>,
    },
    SettingsSet {
        key: String,
        value: Option<String>,
    },
    ModelsList {
        harness: Option<String>,
        project: Option<String>,
    },
}

const VALUE_FLAGS: [&str; 10] = [
    "--project", "--prompt", "--harness", "--model", "--mode", "--title", "--timeout", "--parent", "--path",
    "--limit",
];

pub fn parse(args: &[String]) -> Result<Invocation, CliError> {
    let mut json = false;
    let mut saw_help = false;
    let mut filtered = Vec::new();
    let mut takes_value = false;
    for arg in args {
        // The word after a value flag is its value, even `--help` or `--json`
        // (`sessions send S --prompt --help` sends the text "--help").
        if takes_value {
            takes_value = false;
            filtered.push(arg.clone());
            continue;
        }
        if VALUE_FLAGS.contains(&arg.as_str()) {
            takes_value = true;
            filtered.push(arg.clone());
            continue;
        }
        if arg == "--json" {
            json = true;
            continue;
        }
        if arg == "--help" || arg == "-h" {
            saw_help = true;
            continue;
        }
        filtered.push(arg.clone());
    }
    if saw_help {
        let topic = help_topic(&filtered);
        return Ok(Invocation {
            json,
            command: Command::Help(topic),
        });
    }
    if filtered.is_empty() {
        return Ok(Invocation {
            json,
            command: Command::Help(None),
        });
    }
    match filtered[0].as_str() {
        "help" => {
            let topic = if filtered.len() == 1 {
                None
            } else {
                Some(filtered[1..].join(" "))
            };
            Ok(Invocation {
                json,
                command: Command::Help(topic),
            })
        }
        "projects" => parse_projects(json, &filtered),
        "sessions" => parse_sessions(json, &filtered),
        "settings" => parse_settings(json, &filtered),
        "models" => parse_models(json, &filtered),
        other => Err(CliError::usage(format!(
            "Unknown command {other:?}; see monocode help"
        ))),
    }
}

fn help_topic(filtered: &[String]) -> Option<String> {
    if filtered.is_empty() {
        None
    } else {
        Some(filtered.join(" "))
    }
}

fn parse_projects(json: bool, filtered: &[String]) -> Result<Invocation, CliError> {
    if filtered.len() == 1 {
        return Ok(Invocation {
            json,
            command: Command::Help(Some("projects".into())),
        });
    }
    match filtered[1].as_str() {
        "list" => {
            tail_must_be_empty(&filtered[2..])?;
            Ok(Invocation {
                json,
                command: Command::ProjectsList,
            })
        }
        "create" => parse_projects_create(json, &filtered[2..]),
        "show" => {
            let project = need_positional(&filtered[2..], "PROJECT")?;
            tail_must_be_empty(&filtered[3..])?;
            Ok(Invocation {
                json,
                command: Command::ProjectsShow { project },
            })
        }
        other => Err(CliError::usage(format!(
            "Unknown projects subcommand {other:?}; see monocode help projects"
        ))),
    }
}

fn parse_projects_create(json: bool, args: &[String]) -> Result<Invocation, CliError> {
    let mut name: Option<String> = None;
    let mut parent: Option<String> = None;
    let mut path: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if let Some(rest) = arg.strip_prefix("--") {
            match rest.as_ref() {
                "parent" => {
                    parent = Some(need_value(args, &mut i, "--parent")?);
                }
                "path" => {
                    path = Some(need_value(args, &mut i, "--path")?);
                }
                other => return unknown_option(other),
            }
        } else if name.is_some() {
            return extra_positional(arg);
        } else {
            name = Some(arg.clone());
        }
        i += 1;
    }
    if path.is_some() && name.is_some() {
        return Err(CliError::usage(
            "projects create: --path cannot be used with NAME",
        ));
    }
    if path.is_none() && name.is_none() {
        return Err(CliError::usage("projects create requires NAME"));
    }
    Ok(Invocation {
        json,
        command: Command::ProjectsCreate { name, parent, path },
    })
}

fn parse_sessions(json: bool, filtered: &[String]) -> Result<Invocation, CliError> {
    if filtered.len() == 1 {
        return Ok(Invocation {
            json,
            command: Command::Help(Some("sessions".into())),
        });
    }
    match filtered[1].as_str() {
        "list" => {
            let project = flag_value(&filtered[2..], "--project")?;
            tail_after_flags(&filtered[2..], &[("--project", project.is_some())])?;
            Ok(Invocation {
                json,
                command: Command::SessionsList { project },
            })
        }
        "start" => parse_sessions_start(json, &filtered[2..]),
        "send" => parse_sessions_send(json, &filtered[2..]),
        "stop" => {
            let session = need_positional(&filtered[2..], "SESSION")?;
            tail_must_be_empty(&filtered[3..])?;
            Ok(Invocation {
                json,
                command: Command::SessionsStop { session },
            })
        }
        "show" => parse_sessions_show(json, &filtered[2..]),
        other => Err(CliError::usage(format!(
            "Unknown sessions subcommand {other:?}; see monocode help sessions"
        ))),
    }
}

fn parse_sessions_start(json: bool, args: &[String]) -> Result<Invocation, CliError> {
    let mut project: Option<String> = None;
    let mut prompt: Option<String> = None;
    let mut harness: Option<String> = None;
    let mut model: Option<String> = None;
    let mut mode: Option<String> = None;
    let mut title: Option<String> = None;
    let mut wait = false;
    let mut timeout_secs = TIMEOUT_DEFAULT;
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--wait" {
            wait = true;
            i += 1;
            continue;
        }
        if let Some(rest) = arg.strip_prefix("--") {
            match rest.as_ref() {
                "project" => project = Some(need_value(args, &mut i, "--project")?),
                "prompt" => {
                    let value = need_value(args, &mut i, "--prompt")?;
                    if value.is_empty() {
                        return Err(CliError::usage("sessions start requires --prompt"));
                    }
                    prompt = Some(value);
                }
                "harness" => harness = Some(need_value(args, &mut i, "--harness")?),
                "model" => model = Some(need_value(args, &mut i, "--model")?),
                "mode" => mode = Some(need_value(args, &mut i, "--mode")?),
                "title" => title = Some(need_value(args, &mut i, "--title")?),
                "timeout" => {
                    let raw = need_value(args, &mut i, "--timeout")?;
                    timeout_secs = parse_timeout(&raw)?;
                }
                other => return unknown_option(other),
            }
        } else {
            return extra_positional(arg);
        }
        i += 1;
    }
    let project = project.ok_or_else(|| {
        CliError::usage("sessions start requires --project PROJECT")
    })?;
    let prompt = prompt.ok_or_else(|| {
        CliError::usage("sessions start requires --prompt PROMPT")
    })?;
    Ok(Invocation {
        json,
        command: Command::SessionsStart {
            project,
            prompt,
            harness,
            model,
            mode,
            title,
            wait,
            timeout_secs,
        },
    })
}

fn parse_sessions_send(json: bool, args: &[String]) -> Result<Invocation, CliError> {
    if args.is_empty() || args[0].starts_with("--") {
        return Err(CliError::usage("sessions send requires SESSION"));
    }
    let session = args[0].clone();
    let mut prompt: Option<String> = None;
    let mut wait = false;
    let mut timeout_secs = TIMEOUT_DEFAULT;
    let mut i = 1;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--wait" {
            wait = true;
            i += 1;
            continue;
        }
        if let Some(rest) = arg.strip_prefix("--") {
            match rest.as_ref() {
                "prompt" => {
                    let value = need_value(args, &mut i, "--prompt")?;
                    if value.is_empty() {
                        return Err(CliError::usage("sessions send requires --prompt"));
                    }
                    prompt = Some(value);
                }
                "timeout" => {
                    let raw = need_value(args, &mut i, "--timeout")?;
                    timeout_secs = parse_timeout(&raw)?;
                }
                other => return unknown_option(other),
            }
        } else {
            return extra_positional(arg);
        }
        i += 1;
    }
    let prompt = prompt.ok_or_else(|| {
        CliError::usage("sessions send requires --prompt PROMPT")
    })?;
    Ok(Invocation {
        json,
        command: Command::SessionsSend {
            session,
            prompt,
            wait,
            timeout_secs,
        },
    })
}

fn parse_sessions_show(json: bool, args: &[String]) -> Result<Invocation, CliError> {
    let session = need_positional(args, "SESSION")?;
    let mut limit = LIMIT_DEFAULT;
    let mut i = 1;
    while i < args.len() {
        let arg = &args[i];
        if let Some(rest) = arg.strip_prefix("--") {
            if rest == "limit" {
                let raw = need_value(args, &mut i, "--limit")?;
                limit = parse_limit(&raw)?;
            } else {
                return unknown_option(rest);
            }
        } else {
            return extra_positional(arg);
        }
        i += 1;
    }
    Ok(Invocation {
        json,
        command: Command::SessionsShow { session, limit },
    })
}

fn parse_models(json: bool, filtered: &[String]) -> Result<Invocation, CliError> {
    if filtered.len() == 1 {
        return Ok(Invocation {
            json,
            command: Command::Help(Some("models".into())),
        });
    }
    match filtered[1].as_str() {
        "list" => {
            let rest = &filtered[2..];
            let mut harness = None;
            let mut project = None;
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--harness" => harness = Some(need_value(rest, &mut i, "--harness")?),
                    "--project" => project = Some(need_value(rest, &mut i, "--project")?),
                    word => match word.strip_prefix("--") {
                        Some(name) => return unknown_option(name),
                        None => return extra_positional(word),
                    },
                }
                i += 1;
            }
            if let Some(ref h) = harness {
                check_harness(h)?;
            }
            Ok(Invocation {
                json,
                command: Command::ModelsList { harness, project },
            })
        }
        other => Err(CliError::usage(format!(
            "Unknown models subcommand {other:?}; see monocode help models"
        ))),
    }
}

fn check_harness(harness: &str) -> Result<(), CliError> {
    if SUPPORTED_PROVIDERS.iter().any(|p| *p == harness) {
        Ok(())
    } else {
        Err(CliError::usage(format!(
            "Unknown harness {harness:?}; must be one of: {}",
            SUPPORTED_PROVIDERS.join(", ")
        )))
    }
}

fn parse_settings(json: bool, filtered: &[String]) -> Result<Invocation, CliError> {
    if filtered.len() == 1 {
        return Ok(Invocation {
            json,
            command: Command::Help(Some("settings".into())),
        });
    }
    match filtered[1].as_str() {
        "get" => {
            let key = if filtered.len() > 2 {
                let key = filtered[2].clone();
                tail_must_be_empty(&filtered[3..])?;
                check_setting_key(&key)?;
                Some(key)
            } else {
                None
            };
            Ok(Invocation {
                json,
                command: Command::SettingsGet { key },
            })
        }
        "set" => {
            let key = need_positional(&filtered[2..], "KEY")?;
            check_setting_key(&key)?;
            let value = if filtered.len() > 3 {
                let v = filtered[3].clone();
                tail_must_be_empty(&filtered[4..])?;
                if v == "--reset" {
                    None
                } else {
                    Some(v)
                }
            } else {
                return Err(CliError::usage("settings set requires KEY and VALUE or --reset"));
            };
            Ok(Invocation {
                json,
                command: Command::SettingsSet { key, value },
            })
        }
        other => Err(CliError::usage(format!(
            "Unknown settings subcommand {other:?}; see monocode help settings"
        ))),
    }
}

fn check_setting_key(key: &str) -> Result<(), CliError> {
    if SETTING_KEYS.contains(&key) {
        Ok(())
    } else {
        Err(CliError::not_found(format!(
            "No setting named {key}; known keys: {}",
            SETTING_KEYS.join(", ")
        )))
    }
}

fn parse_timeout(raw: &str) -> Result<u64, CliError> {
    let value: u64 = raw
        .parse()
        .map_err(|_| CliError::usage("sessions: --timeout must be a number of seconds"))?;
    if !(1..=3600).contains(&value) {
        return Err(CliError::usage(
            "sessions: --timeout must be between 1 and 3600 seconds",
        ));
    }
    Ok(value)
}

fn parse_limit(raw: &str) -> Result<usize, CliError> {
    let value: usize = raw
        .parse()
        .map_err(|_| CliError::usage("sessions show: --limit must be a number"))?;
    if !(1..=100).contains(&value) {
        return Err(CliError::usage(
            "sessions show: --limit must be between 1 and 100",
        ));
    }
    Ok(value)
}

fn need_positional(args: &[String], label: &str) -> Result<String, CliError> {
    let word = args
        .first()
        .filter(|a| !a.starts_with("--"))
        .ok_or_else(|| CliError::usage(format!("missing required {label}")))?;
    Ok(word.clone())
}

fn need_value(args: &[String], index: &mut usize, flag: &str) -> Result<String, CliError> {
    let next = *index + 1;
    if next >= args.len() {
        return Err(CliError::usage(format!("{flag} requires a value")));
    }
    *index = next;
    Ok(args[next].clone())
}

fn unknown_option<T>(name: &str) -> Result<T, CliError> {
    Err(CliError::usage(format!("Unknown option --{name}")))
}

fn extra_positional<T>(word: &str) -> Result<T, CliError> {
    Err(CliError::usage(format!("unexpected argument {word:?}")))
}

fn tail_must_be_empty(args: &[String]) -> Result<(), CliError> {
    if let Some(extra) = args.first() {
        return Err(CliError::usage(format!("unexpected argument {extra:?}")));
    }
    Ok(())
}

fn flag_value(args: &[String], flag: &str) -> Result<Option<String>, CliError> {
    let mut i = 0;
    let mut value = None;
    while i < args.len() {
        let arg = &args[i];
        if let Some(rest) = arg.strip_prefix("--") {
            let name = format!("--{rest}");
            if name == flag {
                value = Some(need_value(args, &mut i, flag)?);
            } else if rest != "json" {
                return unknown_option(rest);
            }
        } else {
            return extra_positional(arg);
        }
        i += 1;
    }
    Ok(value)
}

fn tail_after_flags(args: &[String], flags: &[(&str, bool)]) -> Result<(), CliError> {
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if let Some(rest) = arg.strip_prefix("--") {
            let name = format!("--{rest}");
            if flags.iter().any(|(f, _)| *f == name) {
                let _ = need_value(args, &mut i, &name)?;
            } else {
                return unknown_option(rest);
            }
        } else {
            return extra_positional(arg);
        }
        i += 1;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::monocode_cli::ErrorKind;

    #[test]
    fn usage_errors_have_usage_kind() {
        let err = parse(&["nope".to_string()]).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Usage);
    }
}