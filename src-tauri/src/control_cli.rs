//! The desktop executable also provides a small, JSON-only control client.
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::{json, Value};

const USAGE: &str = r#"Clupiler local control — supervise this orchestration run from the lead agent.

Usage: {exe} control ACTION [--json JSON | --input FILE|-] [--request-id ID]

Actions, with the JSON object each one takes:
  list      {}
            The run, every task with its status and latest result, and the
            harness/model IDs you may assign.
  delegate  {"title":"Short title","harness":"<id from list>",
             "model":"<id from list>","prompt":"Self-contained instructions",
             "files":["src/feature"],"dependsOn":["<taskId>"]}
            Queue a worker and return its taskId. "model" is optional and
            defaults to the first model list allows for that harness.
            "files" is the write scope: project-relative paths, where a
            directory covers its descendants and ["."] reserves the whole
            checkout. "dependsOn" holds taskIds that must be reviewed first.
  get       {"taskId":"..."}
            One task, including its latest result.
  wait      {"timeoutSeconds":20}
            Block until a task changes state, or until the timeout (0-25).
            Returns at once when paused, stopped, or nothing is running or queued.
  respond   {"taskId":"...","requestId":7,"decision":"allow"|"deny"}
            Answer an approval an agent is blocked on. Agents never prompt the
            user; list, get and wait report the prompt as that task's
            "needsInput", and it stays stopped until you decide.
  answer    {"taskId":"...","requestId":9,"answers":{"<questionId>":["<optionId>"]}}
            Answer a question an agent asked, or pass "skip":true instead of
            "answers". The question and its options come from needsInput.
  steer     {"taskId":"...","text":"..."}
            Redirect an agent that is still running, without discarding the
            work it has already done. Use this the moment you see it going
            the wrong way; message only lands once it has stopped.
  message   {"taskId":"...","text":"..."}
            Send a stopped worker another turn within its existing scope; it
            keeps its session, checkout and history.
  retry     {"taskId":"...","text":"...","files":["src/feature"]}
            Retry a stopped worker with corrected project-relative write
            scopes. Use this only when the additional files are required.
  cancel    {"taskId":"..."}
            Cancel a task, whether it is running or still queued.
  review    {"taskId":"..."}
            Accept a completed task's result.
  finish    {}
            End the run, once every task is accepted or cancelled.

Usual loop: list -> delegate ... -> wait or get -> steer an agent that drifts,
unblock one with respond or answer -> inspect the changes yourself -> message
for corrections -> review each task -> finish.

When paused, list, get and wait still return the reason and recovery steps.
Do not keep polling or retry mutations. Explain the pause and ask the user to
click Resume in Clupiler. Resume continues interrupted workers in their
retained checkouts. A policy-blocked worker remains stopped until message,
retry or cancel explicitly resolves it.

Output is one JSON line: {"ok":true,"result":...} or {"ok":false,"error":"..."}.
The exit code is 0 only when "ok" is true.

Input must be a JSON object; unknown fields are rejected rather than ignored.
--json takes it inline, --input FILE reads a file, --input - reads stdin.

Every call carries a request ID, and the run applies each ID at most once. A
failed response reports the ID it used whenever the outcome is unknown — a
timeout, say. Retry that exact call with --request-id ID; retrying a delegate
under a fresh ID instead would queue a second worker.

Tasks run inside the Clupiler app, not in this process. Exiting this CLI, or a
failure here, never cancels a task that was already accepted.

Clupiler sets MONOCODE_CONTROL_ENDPOINT and MONOCODE_CONTROL_TOKEN for the lead
agent's process only. They are already in your environment; never print them.
"#;

const ACTIONS: [&str; 12] = [
    "list", "delegate", "get", "steer", "message", "retry", "cancel", "wait", "review", "finish",
    "respond", "answer",
];
const APP_ACTIONS: [&str; 67] = [
    "models.list",
    "learn.status",
    "learn.pack.read",
    "learn.roadmap.save",
    "runpod.guide",
    "runpod.status",
    "runpod.gpus",
    "runpod.propose",
    "runpod.start",
    "runpod.extend",
    "runpod.stop",
    "runpod.bill",
    "runpod.key",
    "runpod.budget",
    "runpod.limit",
    "runpod.delete",
    "runpod.image",
    "runpod.image.result",
    "monos.list",
    "monos.configure",
    "monos.all",
    "chats.recent",
    "chats.read",
    "monos.make",
    "projects.look",
    "projects.look.set",
    "projects.create",
    "sessions.list",
    "sessions.read",
    "sessions.send",
    "sessions.draft",
    "sessions.start",
    "sessions.suggest",
    "checklist",
    "progress",
    "runs.report",
    "prs.watch",
    "prs.unwatch",
    "bugs.report",
    "bugs.list",
    "bugs.take",
    "sessions.stop",
    "sessions.archive",
    "sessions.delete",
    "worktrees.list",
    "worktrees.create",
    "folders.list",
    "folders.move",
    "notes.list",
    "notes.read",
    "notes.write",
    "artifacts.list",
    "artifacts.read",
    "artifacts.write",
    "soul.read",
    "soul.update",
    "memory.read",
    "memory.search",
    "memory.add",
    "memory.replace",
    "memory.remove",
    "habits.list",
    "habits.add",
    "habits.update",
    "habits.run",
    "habits.remove",
    "chat.card",
];
const APP_USAGE: &str = r#"Clupiler app access — on in every project session unless the project's
Operator switch is off. Only runs.report also works with Operator off or between turns.

Usage: {exe} app ACTION [--json JSON | --input FILE|-] [--request-id ID]

Other projects: sessions.list returns the projects this session can reach. Add
"project":"<path or name>" to sessions.list, sessions.read, sessions.send,
sessions.draft or sessions.start to work in one of them. Stopping, archiving,
deleting, folders and worktrees stay in this session's own project. Client
projects are walled off: they see only their own sessions and are never listed.

A Mono works on several projects: add "project":"<path or name>" to the
sessions.*, worktrees.*, folders.* and projects.look* actions to choose which
one. It may be left out when the Mono has a single project.

Actions:
  models.list    {}  Available providers, configured accounts, models, settings and permission modes.
                  routing.settings and routing.notes explain usage priorities and reserves.
                  Each harness reports routing.state (burn, reserve, normal or unknown),
                  left, resetsAt (Unix ms) and pace when known. Accounts may show resetsAt and burn.
  learn.status   {}  Local date, today's plan, courses, progress, cards due and this week's steps. Learn is off in client projects.
  learn.pack.read {"pack":"slug","cards":false}  Scheduled days, steps and links. Set cards:true for full cards.
  learn.roadmap.save {"pack":{"slug":"demo","title":"Demo","units":[]},"mode":"merge"}
                  Add or update units, steps, cards and links by id. Use create for new packs only.
                  Schedule steps with pack.days [{"date":"YYYY-MM-DD","steps":["step-id"]}]. Each date replaces that day's list.
                  Leave out notes, tutor prompts, exercise files and commands.
  runpod.guide   {}  How Runpod works and what the user has to click. Runpod is off in client projects.
  runpod.status  {}  Live runs (ids and models), together (limitUsd, usedUsd, leftUsd), hasKey, balance, budget,
                  setups, recent runs, storage and this chat's card or request. Omit run only with exactly one run on.
                  Pods started outside the app still cost money. Turn them off only where they were started.
  runpod.gpus    {"count":1}  Live GPU prices and stock.
  runpod.propose {"setup":{"name":"DeepSeek","model":"owner/model","contextTokens":131072,"gpus":[{"id":"NVIDIA H200","count":2}],"volumeGb":250,"maxMinutes":180,"quietMinutes":30,"limitUsd":5},"gpuIndex":0}
                  Check a setup or setupId and show a cost card in this chat.
  runpod.start   {"card":"<id>"}  Start from this chat's card, or pass setup or setupId with gpuIndex.
                  Needs a click if the budget does not cover it or it adds a monthly cost.
                  Up to four runs including queued ones. No duplicate model of the same kind.
                  Starts and raises must fit the together limit. runpod.limit asks the user to change it.
  runpod.extend  {"run":"<id>","addMinutes":60,"limitUsd":6}  Ask for more time or a higher limit.
                  Leave out limitUsd to keep the limit. Needs a click if the budget does not cover it.
  runpod.stop    {"run":"<id>"}  Turn off a GPU Clupiler rented.
  runpod.bill    {"run":"<id>"}  Show Runpod's real bill beside the estimate.
  runpod.key     {}  Show a card in this chat that takes the user's Runpod key. {"forget":true} asks to remove it.
                  Never ask for the key in a message and never type it yourself.
  runpod.budget  {"amountUsd":25}  Ask to let agents spend up to this without a click each time. 0 turns it off now.
  runpod.limit   {"amountUsd":60}  Limit for all GPUs together. Lower is set now, higher asks the user.
  runpod.delete  {"storage":"<id>"}  Ask to delete storage from runpod.status. Only the user's click deletes it.
  runpod.image   {"run":"<id>","prompt":"A goldfinch","width":1024,"height":1024,"count":1,"folder":"pictures","name":"bird"}
                  Give the picture run id when several runs are on. Optional seed. Saves PNGs inside this chat's folder.
  runpod.image.result {"job":"<id>","run":"<id>"}  Wait again for a queued or running picture job.
  monos.list     {}  List Monos assigned exclusively to this local project,
                  including id, name, instructions, soulHash and habits.
                  Returns enabled:false and an empty list when Monos are off.
  monos.configure {"name":"Project review","habit":{"name":"Daily review",
                   "instructions":"Review changes and report blockers.",
                   "schedule":{"kind":"daily","time":"09:00"},"enabled":true}}
                  Create or edit only when asked. Suggestions alone do not
                  authorize scheduling work. Both actions require an ordinary
                  project chat. No project override, shared or starter Monos,
                  or deletion. Client work stays on Claude, Codex or
                  Antigravity.
                  Enable Monos in Settings first. Pass name to create or reuse
                  a same-name Mono, or id from monos.list to edit or rename.
                  Pass job, one line on what it does (up to 60 characters), and
                  asks, up to 4 short things to ask it (80 characters each)
                  shown as bubbles above its input; [] restores the usual ones.
                  New chats inherit your provider, model and permission mode.
                  Optional instructions set SOUL.md and require Full access.
                  To replace it, pass soulHash from monos.list as expectedSoulHash.
                  On conflict, list again and preserve intervening edits.
                  Optional habit updates by id or name. Omitted fields stay.
                  New habits need name, instructions and schedule (see habits.add)
                  and start paused unless enabled:true. Use enabled:false to pause.
                  Habits cannot exceed your permissions or loosen a saved limit.
                  Scheduled work uses provider allowance while Clupiler is open.
  monos.all      {}  The Coach's chat only. Every Mono (name, job,
                  mascot, color, projects, habit count) and choices: mascots, colors
                  and the projects on the rail. {"id":"..."} returns one Mono
                  with its SOUL.md text, soulHash and habits.
  monos.make     {"name":"Release Notes","job":"Writes the notes for each release",
                   "asks":["Write notes for the last release"],
                   "mascot":"robot","color":3,"projects":["app"],
                   "instructions":"<SOUL.md>","habit":{...}}
                  The Coach's chat only. Make a Mono, or pass "id" to
                  change one; omitted fields stay. job is the line under its
                  name (up to 60 characters). asks are up to 4 bubbles above
                  its input (80 characters each). color is a palette index or
                  a 6-digit hex; projects replaces its list (paths or names
                  from the rail). instructions need Full access, and replacing
                  an existing SOUL.md needs expectedSoulHash from monos.all.
                  Optional habit updates by id or name; a new habit requires
                  name, instructions and schedule, and starts paused unless
                  enabled:true. It never deletes a Mono.
  projects.look  {}  The project's look: name, label, color (value, palette
                  index or custom hex), mascot (shown and saved) and logo,
                  plus choices.colors and choices.mascots. A Fixer habit
                  with no assigned projects gets the allowed rail paths in projects.
  projects.look.set {"label":"Acme","color":3,"mascot":"crab"}
                  Change any of label (up to 40 characters), color (palette
                  index or a 6-digit hex color) and mascot (a name from
                  choices.mascots). null restores that field's default.
                  Change the look only when the user asks.
  projects.create {"name":"my-app","parent":"~/Documents/projects"}
                  A Mono's own chat only. Make a new, empty project folder
                  (parent defaults to ~/Documents/projects; an existing folder
                  is refused), add it to Clupiler and to the Mono's projects,
                  and return its path to pass as "project".
  chats.recent   {"days":7,"limit":100,"project":"path or name"}
                  Coach only. Recent local chats including archived
                  chats, newest first. Project is optional. Days 1-31, limit
                  1-200. Client chats are counted but never shown.
  chats.read     {"sessionId":"...","only":"user","before":"<turnId>","limit":3,"maxChars":1200}
                  Coach only. Same pages and limits as sessions.read.
                  Omit only to include replies. Pass nextBefore for older turns.
  sessions.list  {"workingOnly":true}  Omit workingOnly to include idle chats.
                  busy means a live turn. working also includes local background jobs,
                  model runs and active workers. Rows include IDs, hasDraft and archived.
  sessions.read  {"sessionId":"...","before":"<turnId>","limit":3,"maxChars":1200}
                  Read up to 3 recent user/assistant exchanges. Tools and
                  reasoning are omitted. Omit before for the newest page;
                  pass nextBefore from a result for older exchanges. maxChars
                  caps each message (200-6000, default 1200).
  sessions.send  {"sessionId":"...","prompt":"...","notifyOnComplete":true}
                  Submit a follow-up to an idle session.
                  A busy session is rejected. Reuse --request-id on retries.
                  Optional notifyOnComplete:true asks for a completion report
                  in the calling Mono's chat. It waits until that Mono is idle.
  sessions.draft {"sessionId":"...","prompt":"..."}
                  Save an unsent draft in an idle session. Existing
                  drafts are preserved; send or remove one in Clupiler first.
                  Reuse --request-id on retries.
  sessions.start {"prompt":"...","title":"0.1 Setup","harness":"codex","model":"codex:...",
                  "effort":"high","account":"cx","role":"worker","reveal":false,
                  "workspaceMode":"current","worktreeCwd":"<path>","draft":false,
                  "placement":"right",
                  "besideSessionId":"<visible session ID>"}
                  Start a session with the prompt. Regular sessions open it as
                  a background tab without stealing focus; Monos place it in
                  the sidebar until opened. Optional "account" targets a
                  configured provider account (exact ID from models.list, label
                  such as "cx", cached email, "main", "other", or "auto").
                  Optional "role" ("worker" default, or "lead") guides Auto
                  account picking. Set
                  reveal:true or placement right or down only when the user
                  asks to see it open; a split puts it beside a visible
                  session pane. A split defaults to the
                  calling session; besideSessionId chooses another visible
                  session in this project, including one just created. Set
                  draft:true to save the prompt unsent; no agent turn runs.
                  Otherwise the turn is submitted.
                  Submitted sessions notify the calling Mono by default when
                  this turn completes, fails or is cancelled. The Mono reviews
                  it and reports back once idle. Set notifyOnComplete:false
                  when the user asks not to receive a report. Drafts do not
                  notify; notifyOnComplete:true cannot be combined with draft:true.
                  Sessions monitored during the same Mono turn form one group:
                  their results arrive together after every session stops.
                  The Mono reviews the whole group and gives one combined report.
                  Rejected launches or follow-ups return a CLI error without
                  a later completion report. When a Mono successfully stops,
                  archives or deletes a monitored session, its pending report
                  for that session is dismissed; acknowledge the action in
                  the current reply. Other sessions' reports are kept.
                  Returns after creation/acceptance, not agent completion;
                  use its ID with folders.move immediately. Optional model,
                  effort, modelSettings, permission mode and workspace choice
                  use composer values. Set worktreeCwd to a path from
                  worktrees.list to choose a specific existing checkout, or
                  workspaceMode:"worktree" and optional worktreeBase to make
                  a new worktree with an automatic branch name. Omit
                  runtimeMode to inherit this
                  session's permission mode; set it to override. Run
                  models.list for allowed IDs. cwd is your project; no attachments.
                  At most 4 sessions start per turn; a 5th or later goes to
                  the project's Ready to start list instead (result has
                  "ready":true) for the user to start.
  sessions.suggest {"prompt":"...","title":"...", same fields as sessions.start}
                  Suggest a session instead of starting it: it goes on the
                  project's Ready to start list (project home and a card in
                  this chat); the user ticks it and presses Start picked.
                  Coach may name a known local project with Operator
                  on in "project". Client projects are excluded.
  checklist      {"action":"set","title":"Before release","items":["Step one",{"text":"Step two","who":"you"}]}
                  Steps for the user, shown in a pane beside this chat; the
                  user can tick them and drag them into another order.
                  Actions: set (replace), add, check, uncheck, remove
                  ({"numbers":[1,2]}, 1-based), clear, move
                  ({"numbers":[4],"to":1}: step 4 becomes step 1) and group
                  ({"numbers":[1,2],"group":"Setup"}; "" takes them out).
                  An item may carry "group": steps sharing one show under
                  that heading, so use it to break a long list into parts.
                  Steps with "who":"agent" are yours and show apart from the
                  user's.
  progress       {"action":"set","goals":[{"text":"Survey the code","minutes":6,"steps":["Read the tests"]}]}
                  Goals for this task, shown as a bar above the chat box with
                  your working time and expected finish. Actions: set (2 to 12
                  goals, starting over), update (1 to 12 goals replacing the
                  unfinished ones), next ({"to":3} starts goal 3, 1-based;
                  omit to go to the next; one past the last finishes all), and
                  clear. Each goal needs "text" (up to 120 characters) and
                  "minutes" (0.5 to 600); optional "steps" (up to 8, 160
                  characters each). Returns numbered goals with minutes,
                  spentMinutes and state (done, current or next), and finished.
                  Estimate your own working time.
  runs.report    {"action":"start","id":"r1","route":"codex:gpt-6.3-astra","task":"review"}
                  Show an outside model in this session's background strip.
                  Repeat start with the same id to update it. End it with
                  {"action":"end","id":"r1"}. Returns this session's live runs.
                  id is 1-128 characters, route 1-120. Optional task is review,
                  build or ask (default). ttlSec is 30-14400 (default 1800).
  prs.watch      {}   wake this chat when its linked PR fails a check or gets a review, then end your turn
  prs.unwatch    {}   stop watching
  bugs.report    {"title":"Sidebar jumps when a chat ends","happened":"...",
                  "expected":"...","steps":"..."}
                  Report a bug in Clupiler itself, from any project. It goes on
                  the Clupiler project's Ready to start list; the user starts
                  the fix there. title is up to 120 characters; expected and
                  steps are optional. Put exact error text in happened, and
                  leave out secrets and private content. An open report with
                  the same title is returned instead of adding a second one.
                  From a client project, describe only what the app did: no
                  client names, code, data or file contents. The project's
                  name and folder are taken out for you.
  bugs.list      {}  Reported bugs, open and taken. {"id":"..."} returns one
                  with its full report. Outside the Clupiler project you see
                  only the ones you reported.
  bugs.take      {"id":"..."}  Only in the Clupiler project. Mark a report as
                  being fixed by this session, so no one else starts it.
  sessions.stop {"sessionId":"..."}
                  Stop a session's current turn and pause its queued messages.
                  The conversation and checkout are kept. Idle sessions are
                  unchanged. Reuse --request-id on retries.
  sessions.archive {"sessionId":"..."}
                  Stop the session if running, save its conversation, and
                  archive it. It can be restored from Clupiler's archive.
                  Open files, terminals and worktrees are kept.
                  Reuse --request-id on retries.
  sessions.delete {"sessionId":"..."}
                  Stop the session if running and permanently delete its
                  saved conversation. Open files, terminals and worktrees
                  are kept. Reuse --request-id on retries.
                  stop, archive and delete cannot target the calling session,
                  Mono chats, habit runs or orchestration workers. Sessions
                  must belong to the chosen project.
  worktrees.list {}  Working copies in this project, with paths and branches.
  worktrees.create {"branch":"feature/name","base":"HEAD","existing":false}
                  Create a worktree on a named new branch from base (a branch
                  or ref). Set existing:true and omit base to use an existing
                  local branch. Pass the returned path as sessions.start's
                  worktreeCwd to start there.
  folders.list   {}  Folders in your current project.
  folders.move   {"sessionId":"...","folderId":"..."}
                  Or use "newFolderName":"Research" to create a folder.
  notes.list     {"limit":30,"offset":0}  Titles and short previews only.
  notes.read     {"id":"..."}  Full body of one note.
  notes.write    {"title":"Plan","body":"Markdown","tags":["work"]}
                  Create a note linked to this session and project. Omit title
                  to derive it from the body. Use {"id":"...","body":"..."}
                  to edit an existing note; title and tags are also optional.
                  Omitted fields stay unchanged. Reuse --request-id on retries.
  artifacts.list {"limit":30,"offset":0}  Mono or habit only. Saved artifact titles.
  artifacts.read {"id":"..."}  Full content of one artifact.
  artifacts.write {"kind":"document","title":"PR review",
                   "summary":"Merge queue and blockers",
                   "body":"<complete Markdown>"}
                  Save a document and attach its card below your chat reply.
                  Artifacts are separate from Notes. Reply briefly; do not
                  repeat the document body in chat. Returns metadata only.
                  kind is "document" (Markdown) or "html": a complete page with
                  its CSS, JS and data inline. It runs in a sandboxed frame:
                  public https scripts, styles, fonts and images load, but
                  fetch, files beside the page, iframes, dialogs and eval do not.
                  To revise, pass {"id":"...","body":"<updated Markdown>"};
                  omitted title stays unchanged. Reuse --request-id on retries.
  soul.read      {}  Mono's own conversation only. Current SOUL.md text and hash.
  soul.update    {"text":"<complete Markdown>","expectedHash":"<hash from soul.read>"}
                  Update your standing instructions only when the user asks.
                  Preserve the other instructions. If the file changed since
                  soul.read, read it again and reapply the requested changes.
                  Habit runs and other sessions cannot change a Mono's soul.
  memory.read    {"topic":"releases"}  Mono only. Without topic:
                  MEMORY.md, how much of it loads, and the topic names.
  memory.search  {"query":"release tags","since":"7d"}
                  Entries across MEMORY.md, topic notes and the archive that
                  share words with query, best first. since is a date or a
                  span (24h, 7d, 2w) and keeps dated entries from then on.
  memory.add     {"fact":"...","topic":"releases","until":"2026-11-01"}
                  Add one dated entry to MEMORY.md, or to a topic file when
                  topic is set. until is optional, for facts that expire.
                  Oldest entries move to the archive when MEMORY.md is full.
  memory.replace {"find":"text of the old entry","fact":"...","topic":"..."}
                  Strike the one entry containing find through and add fact.
  memory.remove  {"find":"text of the entry","topic":"..."}
                  Delete the one entry containing find, for a wrong entry.
  habits.list    {}  Mono only. Your habits: what each does, when it runs
                  next, and how its last run went.
  habits.add     {"name":"Morning CI check","instructions":"...",
                  "schedule":{"kind":"weekdays","time":"09:00"}}
                  Add only after the user agreed to it in this chat. kind is
                  hourly (with "minute"), daily, weekdays or weekly (with
                  "dayOfWeek", 0 = Sunday); time is local 24-hour HH:MM.
                  Each run is a hidden session that posts to this chat only
                  when it has something worth saying.
  habits.update  {"id":"...","name":"...","instructions":"...",
                  "schedule":{...},"enabled":false}  Change or pause one.
  habits.run     {"id":"..."}  Run one within a minute, to try it out.
  habits.remove  {"id":"..."}
  chat.card      Mono or habit only. Post a card to the Mono's chat:
                  {"type":"pr","repo":"owner/repo","number":123,"note":"..."}
                  {"type":"session","sessionId":"...","note":"..."}
                  {"type":"choices","options":["First choice","Second choice"]}
                  {"type":"habit","name":"...","instructions":"...",
                   "schedule":{"kind":"daily","time":"09:00"}}
                  choices accepts 1–4 options. A habit card is a suggestion;
                  the user must start it before it is scheduled.

The output is one JSON line: {"ok":true,"result":...} or {"ok":false,"error":"..."}.
Use --input - to pass JSON on stdin. Never print Clupiler credentials.
Keep the same --request-id when retrying a call after an uncertain result.
"#;

/// Quote for the shell the lead agent actually runs commands in, and only when
/// the path needs it. The path is absolute, so a leading slash means a POSIX
/// shell — where a backslash escapes rather than separates, and so is never
/// safe bare.
fn quoted(value: &str) -> String {
    if !value.starts_with('/') {
        return if value.contains([' ', '\t', '"']) {
            format!("\"{}\"", value.replace('"', ""))
        } else {
            value.into()
        };
    }
    if value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._/-:".contains(c))
    {
        value.into()
    } else {
        format!("'{}'", value.replace('\'', r"'\''"))
    }
}

pub fn help() -> String {
    let exe = std::env::current_exe()
        .map(|path| quoted(&path.to_string_lossy()))
        .unwrap_or_else(|_| "monocode".into());
    USAGE.replace("{exe}", &exe)
}

pub fn app_help() -> String {
    let exe = std::env::current_exe()
        .map(|path| quoted(&path.to_string_lossy()))
        .unwrap_or_else(|_| "monocode".into());
    APP_USAGE.replace("{exe}", &exe)
}

enum Parsed {
    Help,
    Call(String, Value, String),
}

pub fn run(args: Vec<String>) -> i32 {
    run_mode(args, false)
}

pub fn run_app(args: Vec<String>) -> i32 {
    run_mode(args, true)
}

fn run_mode(args: Vec<String>, app_mode: bool) -> i32 {
    let parsed = match parse_args_for(&args, app_mode) {
        Ok(parsed) => parsed,
        Err(error) => {
            println!("{}", json!({"ok": false, "error": error}));
            return 1;
        }
    };
    let (action, input, request_id) = match parsed {
        Parsed::Help => {
            println!("{}", if app_mode { app_help() } else { help() });
            return 0;
        }
        Parsed::Call(action, input, request_id) => (action, input, request_id),
    };
    match send(&action, &input, &request_id, app_mode) {
        Ok(mut value) => {
            if value.get("ok").and_then(Value::as_bool) == Some(true) {
                println!("{value}");
                return 0;
            }
            value = with_retry_hint(value, &request_id);
            println!("{value}");
            1
        }
        Err(Failure { error, sent }) => {
            // The call may have reached the run even though its answer was
            // lost. Hand back the request ID so a retry cannot duplicate it.
            let mut response = json!({"ok": false, "error": error});
            if sent {
                response["requestId"] = json!(request_id);
                response["retryWith"] = json!(format!("--request-id {request_id}"));
            }
            println!("{response}");
            1
        }
    }
}

fn with_retry_hint(mut value: Value, request_id: &str) -> Value {
    // A denied app call never reached the executor. Repeating the same ID
    // cannot grant access, and suggesting it sends agents in loops.
    if value.get("retryable").and_then(Value::as_bool) == Some(false) {
        return value;
    }
    if let Some(object) = value.as_object_mut() {
        object
            .entry("requestId")
            .or_insert_with(|| json!(request_id));
        object
            .entry("retryWith")
            .or_insert_with(|| json!(format!("--request-id {request_id}")));
    }
    value
}

struct Failure {
    error: String,
    /// The request was already on the wire, so the run may have applied it.
    sent: bool,
}
fn unsent(error: impl Into<String>) -> Failure {
    Failure {
        error: error.into(),
        sent: false,
    }
}
fn sent(error: impl Into<String>) -> Failure {
    Failure {
        error: error.into(),
        sent: true,
    }
}

fn send(action: &str, input: &Value, request_id: &str, app_mode: bool) -> Result<Value, Failure> {
    let endpoint_key = if app_mode {
        "MONOCODE_APP_ENDPOINT"
    } else {
        "MONOCODE_CONTROL_ENDPOINT"
    };
    let token_key = if app_mode {
        "MONOCODE_APP_TOKEN"
    } else {
        "MONOCODE_CONTROL_TOKEN"
    };
    let endpoint = std::env::var(endpoint_key).map_err(|_| {
        unsent(if app_mode {
            "No Clupiler app connection. Start this agent turn in Clupiler."
        } else {
            "No Clupiler connection. Confirm the Orchestrator proposal in Clupiler first."
        })
    })?;
    let token = std::env::var(token_key)
        .map_err(|_| unsent("No Clupiler session credential. Start the agent from Clupiler."))?;
    let address: SocketAddr = endpoint
        .parse()
        .map_err(|_| unsent("Invalid Clupiler endpoint"))?;
    if !address.ip().is_loopback() {
        return Err(unsent("Clupiler control only connects to localhost"));
    }
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(3))
        .map_err(|error| {
            unsent(format!(
                "Cannot connect to Clupiler at {address}: {error}. The app may have restarted, or this agent's sandbox may be blocking localhost."
            ))
        })?;
    stream
        .set_read_timeout(Some(Duration::from_secs(40)))
        .map_err(|e| unsent(e.to_string()))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| unsent(e.to_string()))?;
    writeln!(
        stream,
        "{}",
        json!({"token":token,"action":action,"input":input,"requestId":request_id,"namespace":if app_mode { "app" } else { "control" }})
    )
    .map_err(|e| sent(e.to_string()))?;
    let mut line = String::new();
    let max_response: u64 = if app_mode { 4_000_000 } else { 2_000_000 };
    BufReader::new(stream)
        .take(max_response + 1)
        .read_line(&mut line)
        .map_err(|e| sent(format!("No reply from Clupiler: {e}")))?;
    if line.len() > max_response as usize {
        return Err(sent("Clupiler response is too large"));
    }
    serde_json::from_str(&line).map_err(|_| sent("Clupiler returned an invalid response"))
}

fn read_capped(mut source: impl Read) -> Result<String, String> {
    let mut raw = String::new();
    source
        .by_ref()
        .take(262_145)
        .read_to_string(&mut raw)
        .map_err(|e| e.to_string())?;
    if raw.len() > 262_144 {
        return Err("Input exceeds 256 KiB".into());
    }
    Ok(raw)
}

#[cfg(test)]
fn parse_args(args: &[String]) -> Result<Parsed, String> {
    parse_args_for(args, false)
}

fn parse_args_for(args: &[String], app_mode: bool) -> Result<Parsed, String> {
    let is_help = |value: &str| matches!(value, "help" | "--help" | "-h");
    let Some(action) = args.first() else {
        return Ok(Parsed::Help);
    };
    if is_help(action) {
        return Ok(Parsed::Help);
    }
    let action = action.clone();
    let allowed = if app_mode {
        APP_ACTIONS.contains(&action.as_str())
    } else {
        ACTIONS.contains(&action.as_str())
    };
    if !allowed {
        let names = if app_mode {
            APP_ACTIONS.join(", ")
        } else {
            ACTIONS.join(", ")
        };
        return Err(format!(
            "Unknown action: {action}. Use one of: {names}. Run {} --help.",
            if app_mode { "app" } else { "control" }
        ));
    }
    let mut input = None;
    let mut request_id = uuid::Uuid::new_v4().to_string();
    let mut index = 1;
    while index < args.len() {
        let flag = &args[index];
        // `control delegate --help` should explain the command, not fail.
        if is_help(flag) {
            return Ok(Parsed::Help);
        }
        if !flag.starts_with("--") {
            return Err(format!(
                "Unexpected argument: {flag}. Pass the JSON object as --json '<JSON>'."
            ));
        }
        let value = args.get(index + 1).ok_or_else(|| {
            format!("Missing value for {flag}. Run control --help for the argument list.")
        })?;
        match flag.as_str() {
            "--request-id" => request_id = value.clone(),
            "--json" | "--input" => {
                if input.is_some() {
                    return Err("Supply only one input".into());
                }
                let raw = if flag == "--json" {
                    if value.len() > 262_144 {
                        return Err("Input exceeds 256 KiB".into());
                    }
                    value.clone()
                } else if value == "-" {
                    read_capped(std::io::stdin())?
                } else {
                    read_capped(std::fs::File::open(value).map_err(|e| e.to_string())?)?
                };
                let parsed: Value = serde_json::from_str(&raw)
                    .map_err(|e| format!("Invalid JSON: {e}. Pass one JSON object, e.g. --json '{{\"taskId\":\"...\"}}'."))?;
                if !parsed.is_object() {
                    return Err("Input must be a JSON object".into());
                }
                input = Some(parsed);
            }
            _ => {
                return Err(format!(
                    "Unknown option: {flag}. Supported: --json, --input, --request-id."
                ))
            }
        }
        index += 2;
    }
    if request_id.is_empty() || request_id.len() > 128 {
        return Err("Invalid request ID".into());
    }
    if app_mode
        && !request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("App request IDs may contain only letters, digits, - and _".into());
    }
    Ok(Parsed::Call(
        action,
        input.unwrap_or_else(|| json!({})),
        request_id,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| s.to_string()).collect()
    }
    fn call(values: &[&str]) -> Result<(String, Value, String), String> {
        match parse_args(&args(values))? {
            Parsed::Call(action, input, id) => Ok((action, input, id)),
            Parsed::Help => Err("help".into()),
        }
    }
    #[test]
    fn validates_inputs_without_invoking_a_shell() {
        let (_, input, id) = call(&[
            "delegate",
            "--json",
            r#"{"prompt":"$(touch nope) `hello`\nnext"}"#,
            "--request-id",
            "retry-1",
        ])
        .unwrap();
        assert_eq!(id, "retry-1");
        assert_eq!(input["prompt"], "$(touch nope) `hello`\nnext");
        assert!(call(&["delegate", "--json", "[]"]).is_err());
        assert!(call(&["delegate", "--json", "{}", "--json", "{}"]).is_err());
        assert!(call(&["unknown"]).is_err());
    }
    #[test]
    fn explains_help_and_malformed_invocations() {
        assert!(matches!(parse_args(&args(&[])), Ok(Parsed::Help)));
        assert!(matches!(parse_args(&args(&["--help"])), Ok(Parsed::Help)));
        // Agents commonly probe a subcommand for its own usage text.
        assert!(matches!(
            parse_args(&args(&["delegate", "--help"])),
            Ok(Parsed::Help)
        ));
        assert!(call(&["get", r#"{"taskId":"x"}"#])
            .unwrap_err()
            .contains("--json"));
        assert!(call(&["get", "--json"]).unwrap_err().contains("--help"));
        assert!(call(&["get", "--taskId", "x"])
            .unwrap_err()
            .contains("Unknown option"));
        assert!(call(&["get", "--json", "{taskId}"])
            .unwrap_err()
            .contains("Invalid JSON"));
    }
    #[test]
    fn help_names_every_action_and_the_real_executable() {
        let text = help();
        for action in ACTIONS {
            assert!(text.contains(action), "help omits {action}");
        }
        assert!(!text.contains("{exe}"));
        assert!(text.contains("--request-id"));
        let app_text = app_help();
        assert!(app_text.contains("routing.settings"));
        for action in APP_ACTIONS {
            assert!(app_text.contains(action), "app help omits {action}");
        }
    }
    #[test]
    fn quotes_the_control_path_only_when_the_shell_needs_it() {
        assert_eq!(
            quoted("/Applications/Clupiler.app/Contents/MacOS/monocode"),
            "/Applications/Clupiler.app/Contents/MacOS/monocode"
        );
        assert_eq!(quoted("/Users/a b/Clupiler"), "'/Users/a b/Clupiler'");
        assert_eq!(quoted("C:\\Tools\\monocode.exe"), "C:\\Tools\\monocode.exe");
        assert_eq!(
            quoted("C:\\Program Files\\Clupiler\\monocode.exe"),
            "\"C:\\Program Files\\Clupiler\\monocode.exe\""
        );
        // A backslash escapes in a POSIX shell, so bare would rewrite the path.
        assert_eq!(quoted("/Users/a\\b/Clupiler"), "'/Users/a\\b/Clupiler'");
        assert_eq!(quoted("/Users/it's/Clupiler"), r"'/Users/it'\''s/Clupiler'");
    }
    #[test]
    fn app_mode_exposes_only_app_actions_and_safe_request_ids() {
        assert!(matches!(
            parse_args_for(&args(&["notes.list"]), true),
            Ok(Parsed::Call(_, _, _))
        ));
        for action in [
            "sessions.read",
            "sessions.send",
            "sessions.draft",
            "sessions.stop",
            "sessions.archive",
            "sessions.delete",
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action, "--json", r#"{"sessionId":"other"}"#]), true),
                Ok(Parsed::Call(_, _, _))
            ));
            assert!(app_help().contains(action));
            assert!(parse_args_for(&args(&[action]), false).is_err());
        }
        assert!(app_help().contains("draft:true"));
        assert!(app_help().contains("inherit this"));
        assert!(parse_args_for(&args(&["delegate"]), true).is_err());
        assert!(
            parse_args_for(&args(&["sessions.start", "--request-id", "bad/id"]), true).is_err()
        );
        assert!(app_help().contains("notes.read"));
        assert!(app_help().contains("notes.write"));
        assert!(app_help().contains("spentMinutes"));
        assert!(app_help().contains("together (limitUsd, usedUsd, leftUsd)"));
        for action in ["runpod.together", "runpod.stop_all"] {
            assert!(parse_args_for(&args(&[action]), true).is_err());
        }
        for action in [
            "checklist",
            "progress",
            "runs.report",
            "prs.watch",
            "prs.unwatch",
            "bugs.report",
            "bugs.list",
            "bugs.take",
            "worktrees.list",
            "worktrees.create",
            "projects.look",
            "projects.look.set",
            "projects.create",
            "monos.list",
            "monos.configure",
            "learn.status",
            "learn.pack.read",
            "learn.roadmap.save",
            "runpod.guide",
            "runpod.status",
            "runpod.gpus",
            "runpod.propose",
            "runpod.start",
            "runpod.extend",
            "runpod.stop",
            "runpod.bill",
            "runpod.key",
            "runpod.budget",
            "runpod.limit",
            "runpod.delete",
            "runpod.image",
            "runpod.image.result",
            "monos.all",
            "chats.recent",
            "chats.read",
            "monos.make",
            "artifacts.list",
            "artifacts.read",
            "artifacts.write",
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action]), true),
                Ok(Parsed::Call(_, _, _))
            ));
            assert!(app_help().contains(action));
            assert!(parse_args_for(&args(&[action]), false).is_err());
        }
        assert!(app_help().contains(r#""kind":"document""#));
        assert!(app_help().contains("Artifacts are separate from Notes"));
        for (action, input) in [
            ("runpod.stop", r#"{"run":"abc123"}"#),
            ("runpod.bill", r#"{"run":"abc123"}"#),
            ("runpod.key", r#"{"forget":true}"#),
            ("runpod.budget", r#"{"amountUsd":25}"#),
            ("runpod.limit", r#"{"amountUsd":60}"#),
            ("runpod.delete", r#"{"storage":"vol1"}"#),
            ("runpod.image", r#"{"prompt":"bird"}"#),
            ("runpod.image.result", r#"{"job":"abc123"}"#),
            ("runpod.start", r#"{"card":"card1"}"#),
            ("runpod.start", r#"{"setupId":"s","gpuIndex":1}"#),
            (
                "runpod.extend",
                r#"{"run":"abc123","addMinutes":30,"limitUsd":4}"#,
            ),
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action, "--json", input]), true),
                Ok(Parsed::Call(_, value, _)) if value == serde_json::from_str::<Value>(input).unwrap()
            ));
        }
    }

    #[test]
    fn inactive_app_turn_does_not_suggest_retries() {
        let denied = with_retry_hint(json!({"ok":false,"retryable":false}), "id-1");
        assert!(denied.get("retryWith").is_none());
        assert!(denied.get("requestId").is_none());
        let uncertain = with_retry_hint(json!({"ok":false,"error":"timeout"}), "id-1");
        assert_eq!(uncertain["retryWith"], "--request-id id-1");
    }

    #[test]
    fn app_mode_accepts_chat_cards_and_documents_every_type() {
        for input in [
            r#"{"type":"pr","repo":"owner/repo","number":123}"#,
            r#"{"type":"session","sessionId":"other"}"#,
            r#"{"type":"choices","options":["Review","Ship"]}"#,
            r#"{"type":"habit","name":"Check CI","instructions":"Check CI","schedule":{"kind":"daily","time":"09:00"}}"#,
        ] {
            assert!(matches!(
                parse_args_for(&args(&["chat.card", "--json", input]), true),
                Ok(Parsed::Call(action, parsed_input, _))
                    if action == "chat.card"
                        && parsed_input == serde_json::from_str::<Value>(input).unwrap()
            ));
        }
        assert!(parse_args_for(&args(&["chat.card"]), false).is_err());
        let help = app_help();
        assert!(help.contains("chat.card"));
        for kind in ["pr", "session", "choices", "habit"] {
            assert!(help.contains(&format!(r#""type":"{kind}""#)));
        }
    }

    #[test]
    fn app_mode_exposes_soul_actions_and_documents_requested_updates() {
        for (action, input) in [
            ("soul.read", r#"{}"#),
            (
                "soul.update",
                r##"{"text":"# Soul\n","expectedHash":"old-hash"}"##,
            ),
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action, "--json", input]), true),
                Ok(Parsed::Call(parsed_action, parsed_input, _))
                    if parsed_action == action
                        && parsed_input == serde_json::from_str::<Value>(input).unwrap()
            ));
            assert!(parse_args_for(&args(&[action]), false).is_err());
            assert!(app_help().contains(action));
        }
        assert!(app_help().contains("only when the user asks"));
        assert!(app_help().contains("expectedHash"));
        assert!(app_help().contains("Habit runs and other sessions cannot change"));
    }
}
