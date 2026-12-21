use super::SETTING_KEYS;

pub fn help_text(topic: Option<&str>) -> Option<String> {
    match topic {
        None => Some(top_help()),
        Some("app") => Some(crate::control_cli::app_help()),
        Some("projects") => Some(group_help(
            "projects",
            "list                 List registered projects\n  create NAME          Create a project folder and register it\n  show PROJECT         Show one project and its sessions",
        )),
        Some("projects list") => Some(action_help(
            "projects list",
            "List every project the engine knows about.",
            "",
        )),
        Some("projects create") => Some(action_help(
            "projects create",
            "Create a new folder under the parent directory and register it, or add an existing folder with --path.",
            "  --parent DIR   Parent directory (default: projects.parent setting or ~/Documents/projects)\n  --path DIR     Register an existing directory instead of creating NAME",
        )),
        Some("projects show") => Some(action_help(
            "projects show",
            "Show one project by id, name, or path, including its sessions.",
            "  PROJECT        Project id, name, or filesystem path",
        )),
        Some("sessions") => Some(group_help(
            "sessions",
            "list                 List sessions (--project to filter)\n  start                Start a session and send an initial prompt\n  send SESSION         Send another prompt\n  stop SESSION         Cancel a running turn\n  show SESSION         Show recent messages",
        )),
        Some("sessions list") => Some(action_help(
            "sessions list",
            "List sessions across projects or for one project.",
            "  --project PROJECT   Limit to one project",
        )),
        Some("sessions start") => Some(action_help(
            "sessions start",
            "Start a new agent session and send the first prompt.",
            "  --project PROJECT   Project id, name, or path\n  --prompt PROMPT     Prompt text, or - to read stdin\n  --harness ID        Agent harness (default: setting or first provider)\n  --model ID          Model id (default: setting or first model for harness)\n  --mode MODE         supervised | auto-accept-edits | auto | full-access\n  --title TEXT        Session title (default: first line of prompt)\n  --wait              Wait until the turn finishes\n  --timeout SECS      Wait timeout in seconds (default 600, max 3600)",
        )),
        Some("sessions send") => Some(action_help(
            "sessions send",
            "Send another prompt to an existing session.",
            "  SESSION             Session id or unique prefix\n  --prompt PROMPT     Prompt text, or - to read stdin\n  --wait              Wait until the turn finishes\n  --timeout SECS      Wait timeout in seconds (default 600)",
        )),
        Some("sessions stop") => Some(action_help(
            "sessions stop",
            "Cancel the running turn for a session.",
            "  SESSION             Session id or unique prefix",
        )),
        Some("sessions show") => Some(action_help(
            "sessions show",
            "Show session metadata and the latest messages.",
            "  SESSION             Session id or unique prefix\n  --limit N           Number of user/assistant messages (default 6)",
        )),
        Some("settings") => Some(group_help(
            "settings",
            "get [KEY]            Show settings or one key\n  set KEY VALUE        Set a value (--reset clears to default)",
        )),
        Some("settings get") => Some(action_help(
            "settings get",
            "Read CLI defaults stored in the engine.",
            &format!("  Keys: {}", SETTING_KEYS.join(", ")),
        )),
        Some("settings set") => Some(settings_set_help()),
        Some("models") => Some(group_help(
            "models",
            "list                 List models per harness",
        )),
        Some("models list") => Some(action_help(
            "models list",
            "List agent models from each harness provider.",
            "  --harness ID        Limit to one harness\n  --project PROJECT   Resolve models in a project context",
        )),
        _ => None,
    }
}

fn top_help() -> String {
    let product = super::engine::product_name();
    format!(
        r#"MonoCode command-line interface

Usage: monocode <command> [options]
       monocode help [group [action]]

Commands:
  projects list            List registered projects
  projects create          Create or register a project
  projects show            Show one project
  sessions list            List sessions
  sessions start           Start a session
  sessions send            Send a prompt
  sessions stop            Stop a running turn
  sessions show            Show session messages
  settings get             Show settings
  settings set             Change a setting
  models list              List harness models

In a desktop agent turn with Operator enabled:
  app monos.list           List Monos exclusive to this local project
  app learn.status         Show courses, progress and this week's steps
  app learn.pack.read      Read a course's steps, links and optional cards
  app learn.roadmap.save   Add or update a roadmap, steps, cards and links
  app monos.configure      Create or edit a project Mono and its habits
  app --help               Show all app actions and JSON fields

Global:
  --json                   Print one JSON line on stdout

Exit codes:
  0 ok
  1 failed (engine rejected the action)
  2 usage
  3 not found
  4 engine not reachable

Environment:
  MONOCODE_CLI_NO_START=1  Do not start the background engine; fail if it is off

Install:
  ln -s "/Applications/{product}.app/Contents/MacOS/monocode" ~/.local/bin/monocode

Run monocode help <group> for more detail.
"#
    )
}

fn group_help(topic: &str, body: &str) -> String {
    format!(
        "Usage: monocode {topic} <action> [options]\n\nActions:\n  {body}\n\nAdd --json for machine-readable output on stdout.\n"
    )
}

fn action_help(topic: &str, summary: &str, options: &str) -> String {
    if options.is_empty() {
        format!("Usage: monocode {topic} [options]\n\n{summary}\n\nAdd --json for machine-readable output on stdout.\n")
    } else {
        format!(
            "Usage: monocode {topic} [options]\n\n{summary}\n\nOptions:\n{options}\n\nAdd --json for machine-readable output on stdout.\n"
        )
    }
}

fn settings_set_help() -> String {
    r#"Usage: monocode settings set KEY VALUE|--reset [options]

Change a CLI default stored in the engine.

Keys:
  sessions.harness   Default harness when --harness is omitted
  sessions.model     Default model id when --model is omitted
  sessions.mode      Default mode: supervised | auto-accept-edits | auto | full-access
  projects.parent    Folder new projects are created in (default ~/Documents/projects)

Use --reset instead of VALUE to clear a key back to its default.

Add --json for machine-readable output on stdout.
"#
    .to_string()
}
