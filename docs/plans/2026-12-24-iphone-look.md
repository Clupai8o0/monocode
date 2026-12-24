# iPhone look: match the Mac app
The iPhone app does the right things but looks like a wireframe. This brief gives it the Mac app's look. It replaces the colours, shapes and row layouts in `2026-12-23-iphone-screens.md`. Behaviour, wording, accessibility ids and labels, Dynamic Type, haptics and motion rules there still hold unless changed here. Android stays as it is.

## The idea
The Mac app is almost all grey. Colour appears only where it means something: the agent's icon, the project's mascot, effort, a warning. The main action is white. Blue is a small signal, never a big fill.

## 1. Tokens (`Theme.swift`)
| Token | Value | Use |
|---|---|---|
| background | `#171717` | screens, bars |
| surface | `#1F1F1F` | composer, cards, sheet |
| fill | text at 8% | icon tiles, quiet chips, fields on a surface |
| fillStrong | text at 12% | selected row or chip, pressed row, secondary button |
| stroke | text at 9%, 1 px | edge of the composer, cards, option rows, fields |
| strokeStrong | text at 35% | edge of a selected option, focused field |
| primary / onPrimary | white / black | the one main action on a screen: Pair, Start, Allow, Send, Stop, Show answer |
| accent `#4AA3F7` | | online dot, running dot, text cursor |
| link `#7DD3FC` | | links in text only |
| warning `#F5B942`, error, success | as now | as now |

- Disabled primary: fillStrong with textMuted.
- Keep the Increase Contrast rule. Small text must reach 4.5:1 on its own background. `textFaint` is for decoration and placeholders only: move real information (paths, group labels) to textMuted.
- Radii: 6 icon tile, 8 chip and small button, 10 row and card button, 12 field and main button, 14 card, 18 composer and user bubble. A shape inside another has the smaller radius.
- No dividers, shadows or gradients. The only lines are the edges listed above.

## 2. Two new marks
**Agent icon** (`HarnessIcon`): the Mac's own SVGs in `src/assets/providers/` and the inline paths in `src/features/sessions/ui/HarnessIcon.tsx`, added to the asset catalog as `harness-<id>`. Claude, Codex, Antigravity and Omp keep their colours; the others are template images in the text colour. Unknown agent: SF Symbol `terminal`. Sizes: 14 in captions, 16 in chips, 18 in pickers; scale with Dynamic Type. Check each one on screen: Xcode drops some SVG features (masks, filters, gradients). Where it does, ship a rendered PNG at 3x.

**Project mascot** (`ProjectMascot`): the Mac's 8x8 pixel figure in the project's colour on a `fill` tile. Same data and same hash as `projectMascots.ts` and `tabGroupColor` in `tabGroups.ts`, seeded by the last folder name of `cwd`, so a project looks the same on both devices (unless it was customised on the Mac, which the phone cannot know). Hash over UTF-16 units with 32-bit wraparound. Generate the Swift table from the TypeScript, do not retype it. Draw it once as a crisp `Path` or cached image. Decorative: hidden from VoiceOver.

## 3. Names people can read
- **Session title:** same rule as the Mac's `sessionDisplayTitle`, then remove Markdown marks (`**`, backticks, leading `#`), collapse whitespace. Empty: `Untitled session`. Used in rows and in the chat bar.
- **Model:** the model's display name from the cached catalog (`Opus 5.5`), never the raw id. The shared core may get one small additive function that reads the cached catalog without any network or disk work on the main thread. No catalog: drop the `harness:` prefix and tidy the rest.
- The row's accessibility value keeps its current text (`claude · ...`), because the test flows match it.

## 4. Screens
### Projects
- Row: 40 pt mascot tile, then name (`.callout` semibold), then machine and path in one caption. Path textMuted. The machine name is textMuted too; a small dot in front carries the state (accent online, hollow grey offline).
- Bar: host name with its dot as now. Recall becomes an icon button (SF Symbol `rectangle.on.rectangle.angled` or better) in the text colour, id and label unchanged. The menu stays.
- Section label `Projects` in caption, textMuted, above the list, as in the Mac sidebar.
- Empty: a mascot tile, `No projects on this host yet.`, one muted line saying to add one from the Mac.

### Sessions
Each row is the Mac's session card:
```
[icon] Opus 5.5 ........... 2h      caption, textMuted; age right-aligned, tabular digits
Fix the flicker in the sidebar      subheadline semibold, up to 2 lines
[branch] mc/fix-flicker  [pin]      caption, textMuted, middle truncation
```
- Status takes the age's place on the right: running = accent dot + `Running`; needs you = the amber pill; stopped = `Stopped`.
- Rows sit on the background, inset 8 from the edges, radius 10, 4 pt apart. A session that needs you has a `fill` background so it stands out. Pressed = fillStrong.
- No branch: leave out the third line, do not leave a gap.
- Bar: mascot tile (22 pt) beside the project name. `New` becomes a white rounded-square `plus` button, 32 pt drawn, 44 pt touch. Same id, accessible name still `New`.
- Empty: agent-neutral icon tile, `No sessions yet.`, and `Start one` as a white button sized to its text.

### Chat
- **Bar:** agent icon + title, one line. Under it, in caption, the model name, or `Working` with the running dot while it works. `Working` must never wrap or squeeze the title into nothing.
- **Under the bar:** text must not be cut by a hard edge. A 12-16 pt fade from background to clear, drawn over the top of the transcript. It must not cost scroll frames: a static image or gradient layer, no blur. This is the single allowed gradient.
- **User bubble:** surfaceRaised, radius 18, as now.
- **Tool rows:** a 14 pt symbol for the kind of tool when the data gives it (terminal, file, search, globe; otherwise a wrench), title in the normal font in textMuted, command text monospaced only in the opened detail. The status dot shows only while running or on failure; done is quiet. A chevron turns on open. Rows stay the height they are now or get smaller.
- **Thinking:** same row style with `brain` or `sparkles`.
- **Code blocks and tables:** surface + stroke, radius 10; keep the language label.
- **Approval card:** surface + stroke, radius 14. Top line: amber `exclamationmark.circle` + `Allow this?`. Command in a monospaced block on `fill`. `Deny` = fillStrong, `Allow` = white. Order unchanged.
- **Question card:** surface + stroke. Header caption, with `Skip` at the top right (text button, id unchanged). Prompt in medium. Options are full-width rows, stroke edge, radius 10, with a round mark (square for several answers) at the left and the option's description under its label in textMuted. Selected: strokeStrong edge, fillStrong background, white mark with a black tick. `Select all that apply` when several are allowed. Bottom right: `Send`, white, id unchanged. The card's height limit and scrolling stay.
- **Composer:** one card: surface, stroke, radius 18, 8 pt from the screen edges.
  - Text on top, same field and same behaviour.
  - Bottom row, not tappable, caption: agent icon + model, effort bars + effort name, permission icon + name (amber shield for full access). They show what the session runs on. Hide from the right when there is no room; at accessibility sizes keep only the model. Pull the values from `SessionMeta`; leave out what is missing.
  - Send and Stop at the right of that row: white rounded square, radius 9, 32 pt drawn, 44 pt touch, black symbol. Send is always there, dimmed when the field is empty; Stop takes its place while the agent works and the field is empty. With text typed while the agent works, show both, as now.
  - The composer must not be taller than now by more than 40 pt with one line of text.
- **Effort bars** (`EffortMeter`): five bars 3 pt wide, 2 apart, heights 40/55/70/85/100% of 12 pt. Colour by level as in `EffortMeter.css`. Levels it does not know: name only.

### New session
- Sheet on surface. Title `New session`, `Close` in text colour.
- **Agent** chips (label text stays what it is now): icon + name. Selected = fillStrong with a strokeStrong edge, not a colour fill. Others = fill.
- **Model** list: rows with name, provider under it, a tick at the right on the selected one, which has a fillStrong background, radius 10. No blue text.
- **Effort** chips carry the small bars. **Permission** chips carry an icon; full access selected = amber icon and text on fillStrong, not a red block.
- Agents that failed to load: one muted line, `2 agents unavailable`, that opens to the details on tap. Never a wall of error text. When no agent works at all, show the details straight away.
- Footer (message field and Start) sits on its own surface with 16 pt of space above, so it never touches the list behind it. Placeholder `First message (optional)` inside the field; the label above it goes. Start = white.

### Pair
- App mark at the top: the app icon at 56 pt, radius 13. Then the heading and the rest as now, in the new tokens. Fields: fill + stroke, focused edge = strokeStrong. Pair = white.

### Recall and courses
- Same tokens. Reveal and the main grade button are white; other grades fillStrong. Keep meanings that use colour (wrong/right) as small text or icons, not fills.
- Empty and all-done states: icon tile, one line, one muted line.

### Notices and link lines
- Notice: surfaceRaised + stroke, radius 12, a small icon only for errors if the data tells them apart; otherwise none.

## 5. Must still be true
- Speed on the iPhone: start 500 ms or less, a chat opens in 100 ms or less, scroll and streaming frames 8 ms or less. Icons and mascots are decoded once. Transcript cells get no new observers, blur, masks or shadows.
- Transcript layout, follow-the-end, fold anchoring and typing behave exactly as before.
- All flows in `phone/maestro` and `phone/ios/maestro` pass unchanged, and all XCTests.
- Every size of Dynamic Type, Increase Contrast, Reduce Motion and VoiceOver work on the new parts.
