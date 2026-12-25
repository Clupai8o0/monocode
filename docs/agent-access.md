# Agent access with /operator

## Enable access

Ordinary desktop project chats have app access by default when the project's Operator switch is on. Sandboxed Codex chats need a message starting with `/operator` to enable access in that thread. For example, try `/operator set up a daily review of this project at 9 am`. The agent can use `monocode app --help` during its turn for the exact commands and JSON fields.

## CLI actions

Sessions started by an ordinary Operator remain visible in project history.
Monos use the same project actions, with their **Show started sessions** setting
controlling whether their launches appear in the user's history. This is
independent of navigation: `reveal` defaults to `false`, so a background launch
can stay visible in history without switching the user's current conversation.

- `models.list` shows providers, accounts, models, settings and permission modes. `routing.settings` holds the global usage rules. `routing.notes` lists each plan to use first or keep in reserve.
  - Each account reports `signIn` as `in`, `out` or `unknown`, plus `signInEndsAt` in Unix milliseconds when known.
  - `health` lists sign-in and setup issues, including muted ones (`muted: true`). Severity 2 blocks work and severity 1 is a warning.
    A missing `health` means "not checked yet" (a window that just opened, an old snapshot); an empty list means "checked, nothing wrong".
  - Each harness reports `routing.state` as `burn` (use first), `reserve` (skip), `normal` or `unknown`. When available, `left` is the percent remaining, `resetsAt` is Unix time in milliseconds, `pace` scales the model weight and `note` explains the decision.
  - Accounts can report `resetsAt` and `burn`. To use the role lists, call `sessions.start` with `role` set to `frontend`, `backend` or `tests` and omit `harness` and `model`. The reply's `note` explains skips and changes in priority.
- `learn.status` lists courses, progress, cards due and this week's steps. All three Learn actions are unavailable in client projects.
- `learn.pack.read` takes `{"pack":"slug"}` and returns steps, links and progress. Add `"cards":true` for full cards.
- `learn.roadmap.save` takes `{"pack":{"slug":"demo","title":"Demo","units":[]}}`. It merges units, steps and cards by ID. Supply the full list of links to replace it, or `[]` to clear it. Set `"mode":"create"` to refuse an existing pack. Leave out notes, tutor prompts, exercise files, commands and earned XP.
- `runs.report` shows an outside model in **Running in background** for the calling desktop session only. Send `{"action":"start","id":"r1","route":"codex:gpt-6.3-astra","task":"review"}` and then `{"action":"end","id":"r1"}`. A valid session token works between turns and with Operator off while the window is open. Runs expire after 30 minutes by default and disappear on restart.
- `monos.list` shows only Monos assigned exclusively to the chat's local project, including their instructions, `soulHash` and habits.
- `monos.configure` creates a Mono by name or reuses a matching one. Pass an `id` from `monos.list` to edit or rename it. Set `job` to say in one line what it does, and `asks` to up to four suggestions shown as bubbles above its input. Changing standing `instructions` requires Full access and, for an existing file, its current `soulHash` as `expectedSoulHash`.
- A `habit` can be updated by name or ID. New habits need a name, instructions and a schedule. They start paused unless the user requests scheduling and the agent passes `enabled: true`. Runs keep the stricter of the saved and calling permissions and use provider allowance while MonoCode is open.
- Only ordinary chats can use these actions. Shared and starter Monos stay out of scope. Agents cannot change project assignments, delete a Mono or turn on Monos in Settings. A suggestion alone never authorizes setup.
- `sessions.start` creates a session in the current project with a prompt. Set `reveal: true` to open its tab, or `placement: "right"` / `placement: "down"` to split the calling session's pane; `besideSessionId` selects another visible session pane in the project. Reuse the returned session ID as the next `besideSessionId` to build nested layouts. By default it submits the prompt; set `draft: true` to save it unsent without starting an agent turn. It accepts a provider, model, effort or other model settings, permission mode, and current checkout or new worktree choice. Set `worktreeCwd` to a path from `worktrees.list` for a specific existing checkout. Use `worktrees.create` to create a worktree on a named new or existing local branch, then pass its path as `worktreeCwd`. Omit `runtimeMode` to inherit the calling session's permission mode, or set it explicitly to override. It returns the new session ID as soon as the pane and prompt are accepted, so the agent can move it into a folder immediately.
- `sessions.list` shows project sessions and their archived status. `sessions.read` returns up to three recent user/assistant exchanges, with a cursor for older exchanges and a per-message character cap. `sessions.send` submits a follow-up to an idle session, while `sessions.draft` saves an unsent message for the user to review. `folders.list` and `folders.move` organize project sessions in sidebar folders, including a new folder.
- `sessions.stop`, `sessions.archive` and `sessions.delete` take a `sessionId` to manage another session in the project. Monos can select an assigned project with `project`. Stop cancels the current turn and pauses queued messages; archive stops and saves the conversation for later restoration; delete stops and permanently removes the conversation. Open files, terminals and worktrees are kept. These actions cannot target the caller, Mono chats, habit runs or orchestration workers. Reuse the same request ID when retrying a call.
- When a Mono successfully stops, archives or deletes a session it is monitoring, its pending completion report for that session is dismissed, including any queued report. The Mono confirms the action in its current reply. Reports for other sessions and other Monos are kept. Rejected launches or follow-ups return a CLI error without a later completion report.
- `notes.list` returns titles and short previews; `notes.read` returns one full note by ID.
- `notes.list` accepts `limit` and `offset`. `notes.write` creates a note from its
  `body`, with optional title and tags; pass an existing note `id` to update just
  its title, body or tags while preserving the other fields.

Retry an uncertain mutation with the same request ID and identical input.
Unknown fields and invalid options produce errors instead of being ignored.

## Outside agents over MCP

In **Settings > MCP access**, turn on **Allow outside agents**, add a client and copy its one-time config into the agent. Keep MonoCode open.

**Learning** starts at **Off**, including for existing clients. It is separate from session access. Choose **Read** or **Edit roadmaps** and leave projects empty for a learning-only agent. If any selected project is a client project, MonoCode hides and refuses all three learning tools.

| Tool | Learning | What to send |
|---|---|---|
| `monocode_learn_status` | Read or Edit roadmaps | Send `{}` for packs, progress, due cards and this week's steps. |
| `monocode_learn_pack_read` | Read or Edit roadmaps | Send `{"pack":"demo"}` for steps and links. Add `"cards":true` for the full cards. |
| `monocode_learn_roadmap_save` | Edit roadmaps | Send a `pack` object with `slug`, `units` and their `steps`. Include titles for new items. |

A learning-only agent (no projects) sees these three tools and nothing else. It gets paths inside the Courses folder only, never where the folder sits on this Mac, and no machine names or file error text.

Learning limits these three tools. A client with Supervised or Full access can still ask a session it starts to use Learn, as it can ask that session to do anything else. Give a learning agent Read only and no projects.

These tools take no `project`. Saves merge by ID unless you set `mode` to `"create"` to require a new pack. Omitted fields stay unchanged. Use `links: []` to clear links. Keep each call within 256 KB, 60 units and 400 steps. For retries, reuse the same `requestId` and arguments.

Agents can update roadmaps, links and cards. They cannot mark steps done, change progress, read note text or set commands or tutor prompts.

## Orchestration workers

Orchestration workers keep their existing scoped `control` workflow and do not receive this app access.

Return to the [README](../README.md) for a quick start.
