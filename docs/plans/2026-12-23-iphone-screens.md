# Brief: iPhone step 2. Pair, Projects, Sessions and Chat
Build four SwiftUI screens (iOS 18+, Swift 6 mode, main-actor by default) in `phone/ios/MonoCode/` on the shared `MonoCore` framework. They keep the Android app's content, wording, order and dark theme, and scroll, swipe and type like a real iPhone app.

- Needs step 1 first: `RealPhoneModel`, `FakePhoneModel`, `parseMarkdown` and the typed Swift bridge in `MonoCore`.
- Android reference: `phone/app/src/main/kotlin/com/clupai/monocode/ui/`. If this brief and that code disagree on behaviour, follow the code and say so in your report, unless the brief marks the difference as an **iPhone difference**.
- Screens read `PhoneModel` and call its actions. No network, cache or pairing logic in Swift.
- Do not add features Android lacks: no search, swipe actions, row context menus, copy buttons, "jump to bottom" button.
- New session sheet and Recall are step 3. Their buttons exist now and call the model (see 1.9 for the placeholders).

## 1. Shared rules
### 1.1 Colours
One `Mono` enum of static colours. App is dark only (`UIUserInterfaceStyle` = Dark). No other greys, no gradients, no shadows.

| Name | Hex | Used for |
|---|---|---|
| Background | `#171717` | every screen, navigation bar, composer strip, launch screen |
| Surface | `#1F1F1F` | text fields, code blocks, cards, machine banner |
| SurfaceRaised | `#262626` | user bubble, chips, inline code, notice, stop button, disabled button |
| Text | `#EBEBEB` | main text |
| TextMuted | `#9A9A9A` | second line, tool titles, system text |
| TextFaint | `#6B6B6B` | paths, "pinned", placeholders, "Draft", decision suffix, connecting dot |
| Accent | `#7DD3FC` | links, main buttons, online dot, running dot, cursor |
| NeedsYou | `#F5B942` | "Needs you", "Allow this?", offline |
| Error | `#F87171` | errors, failed or denied, unauthorized |
| Success | `#6EE7B7` | completed or allowed dot |

`AccentStrong` (`#38BDF8`) exists in Theme.kt but these screens do not use it. Text on an Accent fill is Background `#171717`. When the system's Increase Contrast setting is on, draw TextFaint text as TextMuted.

### 1.2 Type
System font only. Use native text styles, so Dynamic Type works; their default sizes match Android's.

| Role | Style | Weight |
|---|---|---|
| Pair heading | `.title2` (22) | semibold |
| Navigation title | `.headline` (17) | semibold |
| Project name | `.callout` (16) | medium |
| Chat text, session title, composer, question prompt, empty states | `.subheadline` (15), line spacing +2 | regular; session title medium |
| Buttons in cards, chips | `.subheadline` (15) | medium; main button semibold |
| Second lines, "Thinking", system and tool rows, banners | `.caption` (12) | regular |
| "Needs you", "Stopped", "pinned", "Draft", code language | `.caption2` (11) | medium for "Needs you" |
| Code block, approval command | `.footnote` (13) monospaced | regular |
| Tool detail, approval detail | `.caption` (12) monospaced | regular |

Markdown headings: level 1 `.title3` (20), level 2 18 pt, level 3 `.callout` (16), deeper `.subheadline` (15); all semibold. Scale the 18 with `relativeTo: .title3`.

### 1.3 Dynamic Type
- Support every size, including accessibility sizes. Use minimum heights, never fixed heights, for anything holding text.
- At accessibility sizes: project name and session title may take 2 lines; a session's status moves below its text; Deny and Allow stack vertically with Allow on top.
- One-line text truncates at the tail, except paths, which truncate at the head (`.truncationMode(.head)`).

### 1.4 Spacing and touch
- 4 pt steps. Screen side margin 16 (Pair 20). Corner radii: 10 code, detail and card buttons; 12 fields, main button and notice; 14 approval card; 16 question card; 18 user bubble; 22 composer. Continuous corners.
- Every control has a hit area of at least 44 x 44 pt; send and stop are 48. The whole row is tappable, not just its text.
- **No dividers.** Hide `List` separators and the navigation bar's bottom line. Rows are separated by space and type. The one line allowed is the 2 pt bar beside a Markdown quote.

### 1.5 Safe areas and keyboard
- Lists scroll under the home indicator and stop above it (use content insets, not a clipped frame).
- The composer and question card sit directly above the keyboard, or above the home indicator when it is closed.
- Dragging the chat down closes the keyboard interactively. The composer must track it with no gap or jump.
- Nothing closes the keyboard automatically after send.

### 1.6 Navigation
- The root is a `NavigationStack` whose path is **derived** from `model.screen`: Projects = empty path, Sessions = `[sessions(project)]`, Chat = `[sessions(project), chat(...)]`. Keep the last opened project in Swift for the middle entry. Pair replaces the whole stack.
- The path binding's setter does one thing: if the new path is shorter, call `model.back()` once. Never edit the path yourself. A cancelled swipe calls nothing.
- Back button: a custom leading toolbar button drawn with SF Symbol `chevron.left`, 44 x 44, calling `model.back()`. Hiding the system back button also turns off the edge swipe. Turn it back on through the navigation controller's `interactivePopGestureRecognizer`, enabled only when the stack is deeper than one screen.
- Native push and pop animation. No custom transition.
- **Outgoing screens must not blank.** `back()` clears `session` or `sessions` before the pop animation ends. So:
  - Chat ignores new `session` values once `model.screen` is no longer this chat.
  - Sessions never goes from a list back to its spinner for the same project; on null it keeps the list it has.
  - Chat keeps its Sessions list alive underneath, so the edge swipe reveals the list and not an empty page.
- `back()` returning false (Projects, Pair) does nothing on iPhone. An app never quits itself.

### 1.7 App lifecycle and links
- Create the model once, in the app's init. In debug builds, the launch argument `demo` = true uses `FakePhoneModel`.
- Call `resume()` on first activation and after each return from the background. Call `pause()` when the scene enters `.background`. Ignore `.inactive`. Never call `resume()` twice without a `pause()` between: it would start a second live loop.
- `monocode://pair?...` links go to `model.pairFromLink(url, token, name)`. Not in demo mode.

### 1.8 Notices, alerts and link state
**Notice** (`model.notice`): one floating message.
- Surface raised, radius 12, Text colour, `.subheadline`, padding 14 x 12, side margin 16. Full text, wraps, no close button.
- Position: 12 pt above the bottom safe area or keyboard. On Chat, 8 pt above the composer (above the question card if shown), so it never covers what the user is typing.
- Shows for 4 seconds, then call `dismissNotice()` only if `model.notice` still holds the same text. A new text replaces the old one at once and restarts the timer.
- Post a VoiceOver announcement when it appears. Identifier `notice`.

**Alerts** (native `.alert`, shown from the root over any screen):

| When set | Title | Message | Buttons |
|---|---|---|---|
| `pairingConfirmation` | `Replace current pairing?` | `This link will connect your phone to <address>. Only continue if you trust this host.` | `Replace pairing` -> `respond(true)`; `Keep pairing` (cancel) -> `respond(false)` |
| `discardRecall` | `Discard unsynced answers?` | `Removing this pairing will delete Recall answers saved only on this phone.` | `Discard answers` (destructive) -> true; `Keep pairing` (cancel) -> false |

**Link** (`model.link`) is shown only where Android shows it:

| State | Projects (dot by the title) | Sessions | Chat (line under the bar) |
|---|---|---|---|
| Connecting | TextFaint dot | nothing | nothing |
| Online | Accent dot | nothing | nothing |
| Offline | NeedsYou dot | nothing | `Offline · retrying` in NeedsYou |
| Unauthorized | Error dot | nothing | `This phone was unpaired.` in Error, with a `Pair again` button -> `model.unpair()` |

Do not show the offline message text; Android does not either.

**Offline machine line** (Sessions and Chat): when the project's `machine` is offline, a full-width Surface strip, TextMuted, `.caption`, one line, padding 16 x 6: `<name> offline since HH:mm` (24-hour, phone's time zone), or `<name> offline` if `lastSeenAt` is 0 or less. Use the shared function if step 1 moved it. Look the project up in `model.projects` by id. On Chat it goes below the link line; both can show. VoiceOver announces both lines when they appear.

### 1.9 Placeholders for step 3
- `Screen.Recall`: a page titled `Recall` with the standard back button. Nothing else.
- `newSession` not null: a sheet titled `New session`; dismissing it calls `closeNewSession()`. Without this, the first Back after tapping New would close an invisible sheet and seem to do nothing.

### 1.10 Haptics (iPhone difference: Android has none)
| Action | Feedback |
|---|---|
| Send a message or an answer | light impact |
| Allow, Deny, Stop | medium impact |
| Pick a question option | selection |

Nothing on row taps, back, streaming, or notices.

### 1.11 Motion
| Animates | How |
|---|---|
| Press on filled buttons | scale to 0.97, 120 ms ease-out |
| Row press | SurfaceRaised background while pressed, no scale |
| Notice in and out | fade plus 8 pt rise, 200 ms ease-out |
| Send and stop appearing | fade plus scale from 0.9, 150 ms |
| Tool or Thinking row opening | 150 ms ease-out |
| Running dot | opacity 0.35 to 1.0, 850 ms each way, forever |

Never animate: streamed text, new blocks arriving, scroll to bottom, list reordering, spinner to content, colour changes of dots. With Reduce Motion: the running dot is solid, and fades replace movement and scale.

### 1.12 Test identifiers and labels
The flows in `phone/maestro/` find things by text or id. Maestro on iPhone matches text against an element's label, value, title and placeholder. The pattern must match the **whole** string, ignoring case. This decides how rows are labelled:

- **List rows** are one accessibility element each: label = title, value = second line. `proj` then matches the label exactly, and `claude · .*` matches the value. A default SwiftUI row joins its texts ("proj, vivobook, ...") and **fails the flows**.
- **Icon buttons** keep Android's glyph as the accessibility label, with an SF Symbol drawn on screen: back `←`, send `↑`, stop `■`, menu `⋯`. Add a hint for VoiceOver ("Goes back", "Sends the message", "Stops the agent", "More options"), Voice Control input labels ("Back", "Send", "Stop", "More"), and the ids below.
- Decorative dots are hidden from accessibility; their meaning goes in the row's value or label.

## 2. Screens
### 2.1 Pair (`Screen.Pair`)
A plain `ScrollView` with a stack; not a `Form`. Top to bottom, 16 pt apart, side margin 20, starting 44 pt below the safe area:

1. Heading `Pair with a host`. Id `pair-needed` (step 1's checks use it).
2. TextMuted: `On the host, run ` + inline code `monocode-host pair --name phone` + ` and paste the token.`
3. Three fields. Android's label floats inside the border; on iPhone put the label above the field (`.footnote`, TextMuted) and keep it visible. Field: Surface, radius 12, min height 50, a 1.5 pt Accent border only when focused.
4. `Pair` button: full width, min height 50, Accent, radius 12.

| Field | Label | Details |
|---|---|---|
| Address | `Host address` | placeholder `https://vivobook.tailnet.ts.net`, URL keyboard, Next. Id `pair-address` |
| Token | `Token` | hidden by default, monospaced, ASCII keyboard, Next, trailing text button `Show` / `Hide`. Id `pair-token` |
| Name | `Name` | starts as `Phone`, Done submits. Id `pair-name` |

- Autocorrection off and no capitals on Address and Token. Show/Hide must keep the text, the cursor focus and the keyboard. iOS must not offer to save the token as a password.
- Trim spaces everywhere; also strip trailing `/` from the address. A blank name becomes `Phone`.
- `Pair` is enabled when not busy, the address is not empty and the token matches `^[A-Za-z0-9_-]{43}$`. Disabled look: SurfaceRaised with TextFaint.
- Tap or Done -> `model.pair(baseUrl, token, name)`. Done with invalid input does nothing. Id `pair-submit`.
- **Busy** (`pairingBusy`): a small spinner replaces the button's text; button disabled; fields stay editable and keep their text.
- **Errors** arrive as a notice from the model. Fields keep their text. No inline error text.
- Keep the field texts through background and return. Never write the token to disk or a log from the screen.

### 2.2 Projects (`Screen.Projects`)
**Bar:** inline title made of an 8 pt link dot, 8 pt gap, and the host name (`host.name`, or `MonoCode` when blank or null). Accessibility value of the title: "Connecting", "Online", "Offline" or "Unpaired". Trailing: `Recall` text button in Accent -> `openRecall()`, id `recall`; then an ellipsis `Menu` (label `⋯`, id `more`) with one destructive item, `Unpair` -> `unpair()`. No extra confirmation; the model asks when answers would be lost.

**Content:** `List`, plain style, separators hidden, clear row backgrounds, keyed by project id. Id `projects-list`.

Row (min height 66, padding 16 x 10, id `project-row-<id>`):
- Line 1: `name`, or `cwd` if blank. Text colour, one line.
- Line 2, 8 pt gap: machine label, then `cwd` in TextFaint truncated at the head. The machine label is the offline text from 1.8, else the machine's name, else the host name. Accent when online, TextMuted when offline. The label keeps its width; the path shrinks.
- Accessibility: label = line 1; value = `<machine label>, <cwd>` (the hub flow looks for `Mac.*`, so the machine comes first).
- Tap -> `openProject(project)`. No chevron.

| State | Shows |
|---|---|
| `projects` null | 24 pt Accent spinner, centred |
| empty | `No projects on this host yet.` centred, TextMuted |
| offline with a saved list | the list, normal and tappable, with the NeedsYou dot |

**Pull to refresh** (iPhone difference): `.refreshable` calls `model.refresh()` and ends when `link` leaves Connecting, or after 5 seconds. Keep the order the model gives. Never sort in Swift.

### 2.3 Sessions (`Screen.Sessions(project)`)
**Bar:** back button (id `back`), inline title = project name or `cwd`, trailing `New` text button in Accent -> `openNewSession()`, id `new-session`. Under it, the offline machine line when it applies.

**Content:** `List` as on Projects, keyed by session id. Id `sessions-list`. Pull to refresh works the same way.

Row (min height 68, padding 16 x 10, id `session-row-<id>`):
- Line 1: title, or `Untitled session` if blank; then `pinned` in TextFaint if pinned. The title shrinks first.
- Line 2, TextMuted, one line: harness, model, branch and age, skipping blanks, joined with ` · `. Example: `claude · opus-5.5 · phone-ui · 5m`.
- Age: under 1 min `now`, under 1 h `5m`, under 1 day `3h`, else `2d`; nothing if `updatedAt` is 0 or less. Updates once a minute.
- Trailing status, first match wins:

| Condition | Shows |
|---|---|
| `needsInput` | `Needs you` pill: NeedsYou text on NeedsYou at 16% |
| status `running` | 8 pt pulsing dot |
| status `interrupted` | `Stopped`, TextMuted |
| otherwise | nothing |

- Accessibility: label = title; value = **line 2 first**, then status ("Needs you", "Running", "Stopped"), then "Pinned". The flows match `claude · .*` and `codex · .*` from the start of the value.
- Tap -> `openSession(summary)`.

| State | Shows |
|---|---|
| `sessions` null | centred spinner |
| empty | `No sessions yet.` in TextMuted, 12 pt below it `Start one` in Accent -> `openNewSession()` |
| offline with a saved list | the list as normal; no link message, as on Android |

### 2.4 Chat (`Screen.Chat(projectId, sessionId, title)`)
Top to bottom:
1. **Bar:** back button (id `back`), inline title = `session.meta.title`, else the screen's title, else `Session`. Trailing, only while working: 7 pt pulsing dot and `Working` in TextMuted. **Working** = `session.status == "running"` or `session.meta.busy`.
2. Link line, then offline machine line (1.8).
3. **Transcript**, filling the space.
4. **Question card**, when `session.meta.pendingQuestion` is set.
5. **Composer**, always there.

| State | Shows |
|---|---|
| `session` null | centred spinner in the transcript area; the composer already works |
| no visible blocks | empty transcript, no text |
| offline | saved transcript, link line; sending still allowed and handled by the model |

## 3. Chat details
### 3.1 Blocks
Drop blocks with `internal == true`. 12 pt between blocks, 16 pt side margin, 12 pt above the first and below the last.

| Role | Rendering |
|---|---|
| `user` | Right-aligned bubble, max 85% width, SurfaceRaised, radius 18, padding 14 x 10. Plain text, no Markdown. If `draft`: `Draft` below it, TextFaint |
| `assistant` | Full width, no bubble, Markdown (3.2) |
| `reasoning` | `Thinking`, TextMuted, min height 44. Tap toggles the text under it. Starts closed, also while streaming |
| `tool`, `approval` | Undecided `approval` -> approval card (3.3); otherwise a tool row |
| `system` | Centred `.caption`; Error colour when `notice == "error"`, else TextMuted |
| anything else (`plan`, `tasks`, `image`, `handoff`, unknown) | `text` in TextMuted `.caption`; no row at all if blank |

**Tool row:** 7 pt dot, 8 pt gap, one monospaced TextMuted line: `tool.title`, else `text`. Then in TextFaint ` · allowed`, ` · denied` or ` · cancelled` when `approval.decided` is set.
- Dot: `completed` Success; `failed` Error; `pending` or `in_progress` Accent; any other status: decided `allow` Success, `deny` or `cancelled` Error, else Accent.
- With non-blank `tool.detail`: min height 44, tap toggles a Surface box (radius 10, padding 10) with the detail, monospaced, unwrapped, scrolling sideways, max 30 lines. Without detail: not tappable.
- VoiceOver: a button with value "Expanded" or "Collapsed"; the status is spoken ("completed", "failed", "running").
- Open or closed is remembered per block id while the chat is open, and survives scrolling away.

### 3.2 Markdown
Map `parseMarkdown` output one to one. 8 pt between pieces.

| `MdBlock` | Rendering |
|---|---|
| Paragraph | body text; keep line breaks inside it |
| Heading | sizes in 1.2; 4 pt extra above unless it is the first piece |
| Bullet | `•` in TextMuted, 8 pt gap, hanging indent; 14 pt more per `depth` |
| Numbered | `<n>.` in TextMuted, same layout |
| Quote | TextMuted, 12 pt indent, 2 pt TextFaint bar on the left |
| Code | Surface, radius 10, padding 12; language in TextFaint above if present; unwrapped, scrolls sideways |

Spans: bold = semibold; italic; code = monospaced at 0.9 size on SurfaceRaised with one space each side; link = Accent, underlined, opens with the system `openURL`. A URL that cannot open does nothing. No syntax colours.

**Streaming cursor:** ` ▍` in TextFaint after the last piece's text; on its own line if there is no text yet or the last piece is code. It does not blink and is not in the accessibility label.

### 3.3 Approval card
In the transcript, in the block's place. Surface, radius 14, padding 14, 10 pt between parts: `Allow this?` (NeedsYou, medium) / title, monospaced, wraps fully / detail if any, monospaced TextMuted, max 8 lines / two equal buttons, min height 48: `Deny` (1 pt TextFaint outline) and `Allow` (Accent fill, semibold).

- `approve(runId, requestId, .allow or .deny)`, with the `runId` that was on screen with the card. No runId: do nothing.
- The card stays until the session says it is decided, then becomes a tool row. No optimistic change; a failure shows as a notice.
- Buttons must not swallow scrolling. Keep each text its own accessibility element.

### 3.4 Question card
Above the composer, side margin 12, Surface, radius 16, padding 14. It hugs short content. Max height is the smaller of 340 pt and the space left with 80 pt of transcript visible; past that it scrolls inside. 12 pt between parts:
- `prompt.title` if not blank.
- Per question: `header` (TextMuted) if not blank; `prompt`; options as wrapping chips (SurfaceRaised; selected = Accent fill with Background text; min height 44); a field with placeholder `Other` if `allowCustom`.
- Right-aligned: `Skip` (TextMuted) -> `skipQuestion(runId, requestId)`; `Send` (Accent) -> `answer(runId, requestId, answers, custom)`.

Rules:
- Single choice: a tap replaces the choice; tapping it again keeps it. Multi choice: a tap toggles.
- `answers` leaves out questions with nothing picked. `custom` is trimmed and leaves out blanks. `Send` is always enabled, even with nothing chosen.
- Picks and typed text are keyed by **runId and requestId together**. A new session value for the same question must not reset them; another run's question starts empty.
- Android does not show `option.description`. Neither do we.
- Chips have the selected trait. Ids: `question-card`, `question-send`, `question-skip`.
- If the transcript was at the bottom, it stays at the bottom when the card appears, grows or goes.

### 3.5 Composer
A row, bottom-aligned, padding 12 x 8, 8 pt gaps, Background: the field (Surface, radius 22, min height 48, padding 16 x 12), then the buttons.

- Placeholder `Message`. Grows from 1 to 6 lines, then scrolls inside. Return adds a new line. Id `composer`, on the text input itself.
- Build it as a small `UITextView` wrapper, not `TextField`: smart quotes and smart dashes must be **off** (`--flag` must not become a long dash), and SwiftUI's field cannot do that. Autocorrect and dictation stay on.
- Send (48 pt circle, Accent, `arrow.up`, id `send`) shows only when the text is not blank.
- Stop (48 pt circle, SurfaceRaised, `stop.fill`, id `stop`) shows only while working -> `stop(runId)`. Both can show together, send first.

**Send:** in one synchronous step: trim the text, clear the field, `saveDraft(id, "")`, `model.send(text)`, turn on stick-to-bottom. A pending autocorrection must not put text back into the cleared field.

**Nothing typed is lost:**
- On open, fill the field from `draft(sessionId)`. On every change, call `saveDraft(sessionId, text)` at once, with no delay.
- When `unsent[sessionId]` is set for the chat on screen: take it with `takeUnsent`, then the new text is the returned text if the field is blank, else `<returned>\n\n<field>`. Set the field and `saveDraft` in the same synchronous step, with no `await` between. React to every new `serial`.
- An outgoing chat must not take unsent text; the next one shown does.
- Only send and this merge may set the field from code. Session updates never touch the field, its cursor or its marked text (Japanese or Chinese typing).

### 3.6 Performance design
Budgets on an iPhone 16 Pro, release build: chat opens in 100 ms; agent text visible within 200 ms of arriving; a 2,000-block chat scrolls with no frame over 8 ms; cold start to the first list in 500 ms.

**Use a `UICollectionView` for the transcript**, wrapped in one `UIViewRepresentable`, with a diffable data source and `UIHostingConfiguration` cells holding SwiftUI rows. It reuses cells, updates one row alone, and gives exact control of the bottom. `LazyVStack` keeps growing and guesses heights badly at 2,000 rows; `List` gives too little control of the bottom. Projects and Sessions use plain `List`.

**Rows, not blocks.** Each Markdown piece of an agent block is its own row, id `<blockId>#<index>`; every other block is one row, id `<blockId>`. A long answer then never lays out in one frame, and streaming changes only its last row or two. Row spacing comes from the row: 8 pt inside a block, 12 pt between blocks.

**A row is a small Swift value** (`Equatable`, `Sendable`) with ready-to-draw content (an `AttributedString` for text). Cells never touch Kotlin objects, parse or format. Approval rows include the runId.

**One background builder per open chat** turns each `HostSession` into rows:
1. Compare each block with the last one of that id: same object first (deltas keep unchanged blocks as the same object), then by equality. Unchanged blocks reuse their rows.
2. Parse changed agent text with `parseMarkdown` off the main thread. Cache by block id and text. Each version is parsed once, never in a view body.
3. Publish the row ids plus the ids whose content changed.
While it works, keep only the newest waiting session; drop those in between. At most one update to the screen every 50 ms, but the first change after a quiet spell goes straight through, and the final one is never dropped.

Kotlin session objects are immutable, so one `@unchecked Sendable` box to hand them over is fine. Comment it.

**Applying an update:** if the ids are the same, reconfigure only the changed rows. If they changed, apply a snapshot without animation. Never reload everything. The raw `session` must not be an observed property of the Chat view: the bar, question card and composer each observe only the few values they show. Typing must not re-render the transcript, and streaming must not re-render the composer.

**Opening:** build the last 40 blocks first and show them at the bottom, then add the older ones above without moving what is on screen. Before the first show, repeat layout and scroll to the end until the offset stops changing (at most 3 passes). The user must never see a jump.

**Scroll to bottom:**
- `stick` starts true. The user dragging towards older content turns it off. Scrolling to rest at the bottom (within 2 pt) turns it on. Sending turns it on.
- With `stick` on, any content change, card, composer or keyboard size change keeps the end in view, without animation.
- With `stick` off, new content never moves what the user is reading.
- The status bar tap scrolls to the top and turns `stick` off.

**Cold start:** the model's init already holds the saved projects, so the first frame shows them. No splash or intro. The launch screen is plain `#171717`. Nothing else runs before the first frame.

**Measure** with signposts: launch -> first project row; tap -> first transcript frame; session value received -> row drawn. Test with a generated 2,000-block session (mixed roles, a 300-line code block, one streaming block) in debug demo mode, scrolled end to end in Instruments on a device. A simulator run does not prove the frame budget; say so if that is all you have.

## 4. Flows to pass
Maestro's `back` command does nothing on iPhone, and the bundle id differs. The flows need the small edits in Open questions 1 and 2. Keep every other line.

| Flow | Steps on these screens | Needs |
|---|---|---|
| `chat.yaml` | open `proj` -> open `claude · .*` | row label `proj`; row value starting `claude · ` |
| | type `pick [[fake:question]]`, tap `↑`, wait `Which color?`, tap `Blue`, tap `Send`, wait `You answered: "Blue".*` | id `composer`; label `↑`; prompt, chip and `Send` as separate elements; agent paragraph's label = its full text |
| | type `approve this [[fake:approval]]`, tap `↑`, wait `Allow this?`, tap `Allow`, wait until `Allow this?` is gone | card texts and buttons as separate elements; the card fully visible above the keyboard |
| | type `[[fake:long secs=30]]`, tap `↑`, wait `■`, tap `■`, wait until `■` is gone | label `■`; stop leaves the tree when idle |
| | back, see `claude · .*` | `←` |
| `offline-send.yaml` (host stopped) | open `proj` -> `claude · .*`, wait `Offline.*` | saved lists open offline; link line `Offline · retrying` |
| | type `keep me`, tap `↑`, see `keep me` and `Couldn't send.*` | the text input exposes its text as value; notice up for 4 s |
| | tap `←`, reopen the chat, see `keep me` within 5 s | draft restored |
| `hub-approve.yaml` | see `${HUB_PROJECT}` and `Mac.*`, tap `monocode-smoke-.*`, tap `codex · .*`, wait `Allow this?`, tap `Allow`, wait until gone | project value starts with the machine name |
| `new-session.yaml` (passes in step 3) | open `proj`, tap id `new-session`; at the end id `composer` and `hello from the phone` | id `new-session`; user bubble label = its text |
| `recall.yaml` (passes in step 3) | launch with `demo`, tap id `recall` | id `recall`; the demo launch argument |

Test setup: turn off autocorrect in the simulator's keyboard settings, so `[[fake:...]]` is typed as written. Do not turn it off in the app. `hub-approve.yaml` is started by `tests/phone-hub/android.mjs`; the iPhone needs its own runner later.

Also check by hand:
- edge swipe back from Chat and Sessions, finished and cancelled; the page underneath is never blank
- a pairing link while paired (both answers), and one with a missing token
- typing while a refused message comes back; typing Japanese while the agent streams
- `--flag "x"` arrives at the host exactly as typed
- largest accessibility text size, VoiceOver through one approval and one question, Reduce Motion
- iPhone SE size with the keyboard and a long question open

## 5. Open questions
Build the recommended answer unless the lead says otherwise.

1. **`back` in `chat.yaml` does nothing on iPhone.** Recommended: change that line to `tapOn: "←"`; it works on both phones (`offline-send.yaml` already does it).
2. **The flows name Android's app id** (`com.clupai.monocode`; iPhone is `com.clupai.monocode.next`). Recommended: `appId: ${APP_ID}`, passed by each runner.
3. **Glyph labels are poor for VoiceOver** ("upwards arrow"). Recommended: ship with glyph labels, hints and ids now; later add the same ids on Android, move the flows to ids, and use real words.
4. **Drafts live only in memory in the shared model**, so if iOS ends the app in the background, typed text is lost. Android restores the open chat's field after the system ends it. Recommended: save `drafts` and `unsent` to disk in the shared model, cleared when the pairing changes. A lead decision, because it changes `phone/core`; do not work around it in Swift.
5. **`openSession` reads and decodes the saved chat on the main thread.** With 2,000 blocks that alone may break the 100 ms budget. Recommended: measure it first; if it takes over 50 ms, move the read off the main thread in the shared model.
6. **Pull to refresh does not exist on Android's Projects and Sessions**, though `refresh()` does. Recommended: include it; iPhone users expect it.
7. **"Cold start to the session list."** The app always opens on Projects. Recommended: measure to the first project row, and do not add a restored last screen.
8. **Sessions shows no sign of a lost link or a revoked pairing**, and with nothing saved it spins forever. Recommended: match Android now; later show the Chat link line on Sessions in both apps.
9. **A chat deleted on the host shows a spinner forever** (`session` becomes null). Recommended: match Android now; fix it in the shared model with a notice and a return to Sessions.
10. **TextFaint on Background is about 3.4:1 contrast**, under the 4.5:1 guideline for small text. Recommended: keep the owner's colour, and use TextMuted under Increase Contrast.
11. **Very long code blocks** stay one row, because they scroll sideways as one. Recommended: measure 300 lines; if a frame goes over 8 ms, draw code over 200 lines with a non-editable `UITextView`.
