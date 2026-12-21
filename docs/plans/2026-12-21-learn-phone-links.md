# Links on the phone (Learn, 21 Dec 2026)

**In one line:** the phone deck carries each step's and course's links, and the Android Recall screen shows them: under a card once it is answered, and in a new Courses view with the roadmap.

Sam picked this on 21 Dec after Learn for agents shipped (`2026-12-21-learn-agents.md`). Until now the deck left out every URL on purpose, so the phone showed cards only.

## Deck (laptop, `src/features/learning/model`)

| Type | Change |
|---|---|
| `DeckStep` | new optional `links?: PackLink[]` |
| `DeckPack` | new optional `links?: PackLink[]` |

- A step's `links` is its video first (label, or `"Video"` when it has none), then `step.links`, one entry per URL (first wins), at most 13.
- A pack's `links` is `pack.links`, at most 12.
- Each entry is `{ url, label? }` only. A list with nothing in it is left out, so a pack with no links publishes exactly the bytes it does today.
- Still never in the deck: notes, tutor text, exercise files and commands, minutes, XP.
- `schema` stays 1. An older phone ignores the new field; a newer phone treats a missing field as no links.

## Phone core (`phone/core/.../learn/Review.kt`)

| Name | Shape |
|---|---|
| `DeckLink` | `url: String`, `label: String? = null`; `title` = label, or the host without `www.`, or the URL |
| `DeckStep.links`, `DeckPack.links` | `List<DeckLink> = emptyList()` |
| `ReviewItem.links` | the step's usable links |
| `LearnDeck.outline(events, now, zone)` | `List<CourseOutline>` |
| `CourseOutline` | `slug`, `title`, `links`, `units: List<UnitOutline>`, `done: Int`, `total: Int` |
| `UnitOutline` | `id`, `title`, `steps: List<StepOutline>` |
| `StepOutline` | `id`, `title`, `done`, `current`, `links` |

- A usable link starts with `http://` or `https://` (any case), is at most 2,000 characters and has no whitespace or control characters. Anything else is dropped: the hub document is not trusted to be clean.
- At most 13 links a step and 12 a course reach the screen.
- `current` is true for the first step of a course that is not done, the same rule `review` uses to pick new cards.

## Recall screen (`phone/app/.../ui/RecallScreen.kt`)

**On a card.** Once the whole answer is showing, and the step has links, a muted "Links for this step" label sits under the why text, then one row per link. Nothing about links shows before the answer.

**Courses view.** A "Courses" text button in the Recall header (left of the due count) swaps the content for the roadmap. Back (arrow or system) returns to the card. It is local screen state, not a new `Screen`.

| Part | Looks like |
|---|---|
| Header | "←" and "Courses" |
| Course | title, then "12 of 20 steps done" in muted text. Tap opens or closes it. One course alone starts open |
| Open course | its links, then each unit: the unit title as a small muted label, then its steps |
| Step | "✓" (done, muted title), "→" (current, accent title) or "○", then the title |
| Step links | under the step, indented to the title |
| No courses | the same "No courses on this phone yet" text as today |

**A link row.** One line: the link's title in the accent colour, then "↗". At least 48 dp tall, the whole row taps. It opens the system browser. If nothing can open it, show the notice "No app can open this link." Spoken as "Open <title>".

Space and type separate the parts. No divider lines, no cards around steps.

Test tags: `recall-courses` (the button), `recall-course-<slug>`, `recall-step-<slug>-<id>`, `recall-link` (every link row), `recall-links` (the label on a card).

## Acceptance checks

1. A pack whose step has a video and two links, one sharing the video's URL, publishes that step with two links, video first.
2. A pack with no links and no videos publishes a deck with no `links` key anywhere, and `pushDeck` reports "unchanged" against a hub that already holds today's deck for it.
3. The deck still holds none of: `dir`, `file`, `test`, `tests`, `xp`, `note`, `tutor`, `minutes`.
4. The phone decodes a deck with links, a deck without them, and a deck with unknown extra fields.
5. `javascript:`, `file:`, `intent:` and blank URLs never reach `ReviewItem.links` or an outline.
6. `outline` marks done steps from the log, exactly one current step per unfinished course, and counts `done` of `total`.
7. Speed: `outline` for 400 steps and 5,000 events takes under 50 ms on the test JVM; opening Courses does no disk or network work.
8. Maestro `recall.yaml` on the demo data: answer the first card, see its link; open Courses, see a course and a step, go back to the card.

## Left out

- Marking a step done from the phone.
- Opening notes or exercises on the phone.
- An iPhone screen (January SwiftUI app).
