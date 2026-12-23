# iPhone app for the new MonoCode: plan (22 Dec 2026)

**In one line:** build a native iPhone app that does what the Android app does today, on the same Vivobook hub
(the always-on machine the phone talks to). Do not port the old iPhone app.

**Status:** approved by Sam on 23 Dec 2026. Being built step by step on `feat/iphone-app`.

## Why not port the old one

- The install script itself is 30 lines and would run in the new repo. What it installs is the problem.
- It installs the old-style app, which talks straight to the Mac or to the old Vivobook engine. It cannot talk to
  the new hub, so it would not show the Vivobook's new chats.
- Its extras (terminal, files, Monos, Home lab, lock screen) need old host code the new app does not have:
  39 commits, about 7,000 lines.
- You already picked a SwiftUI iPhone app for January. This starts it now.

## What you get first (the same as Android today)

| Screen | What it does |
|---|---|
| Pair | One pairing with the Vivobook |
| Projects, Sessions | Vivobook and Mac chats in one list, with "needs you" |
| Chat | Live text, send, stop, approve, answer questions; a message typed offline sends later |
| New session | Pick model and effort, start a chat on the Vivobook |
| Recall | Review cards and course links |

Not in the first version, as on Android: push alerts, starting a new Mac chat, terminal, files, Monos, Home lab,
lock-screen activity.

## How it is built

| Part | Choice | Why |
|---|---|---|
| Screens | SwiftUI (your pick) | Looks and scrolls like an iPhone app. Same layout and dark theme as Android |
| Logic: protocol, sync, cache, pick rules, card scheduling | Share the Android app's Kotlin code with the iPhone (Kotlin Multiplatform compiles it for both) | Written and debugged once; the new-session rules alone took about ten fix rounds. Only the network, file and clock code is Android-only |
| If sharing fights back | After 1 day without an iPhone build that lists projects, copy the logic to Swift with its tests | Caps the tooling risk |
| Hub | No change: the same 10 calls Android uses | Nothing to redeploy on the Vivobook |
| Where | `phone/ios/`; app id `com.clupai.monocode.next` | Installs beside the old iPhone app |
| Onto the phone | One script over a cable, which also pairs it. TestFlight (install without a cable) after your OK | Uploading is outward-facing |

## Steps

| # | Step | You can try | Rough size |
|---|---|---|---|
| 0 | Spike: shared logic builds for iPhone; a bare app lists projects in the simulator | Nothing yet | 1 day |
| 1 | Logic shared by both phones | Android, unchanged | 1-2 days |
| 2 | Pair, Projects, Sessions, Chat | Read and answer chats in the simulator | 3 days |
| 3 | New session, offline send, Recall | The whole first version in the simulator | 2 days |
| 4 | Your iPhone: install script, pairing, speed numbers | The app on your iPhone 16 Pro | 1 day + 15 min of yours |
| 5 | TestFlight | Install and update without a cable | Half a day, needs your OK |

About two weeks in all. Each step ends with tests, a review and a commit.

## Done when

1. The five Android test flows pass on the iPhone simulator: chat (question, approval, stop), new session,
   offline send, recall, and approving a hidden Mac chat through the hub.
2. On your iPhone 16 Pro: cold start to the session list in 500 ms or less; a chat opens in 100 ms or less;
   agent text shows 200 ms or less after the hub has it; a 2,000-block chat scrolls with no frame over 8 ms.
3. Android is unchanged: its tests and flows pass before and after the logic is shared.
4. Client projects never appear (the hub already refuses them).
5. The pairing token lives in the iPhone Keychain and never in a log.

## Needs from you

- Step 4: the iPhone on a cable, unlocked, Developer Mode on, Tailscale signed in.
- Step 5: an OK to upload to TestFlight.

## Risks

| Risk | Answer |
|---|---|
| Shared-logic tooling eats time | The 1-day cap in step 0, then the Swift copy |
| Sharing breaks Android | Android's network code stays as it is behind a small adapter; its tests run before and after |
| Two phones drift apart later | Shared logic; one list of test flows both must pass |

## Builders

GPT-6.3 Astra builds the logic and the screens. Opus writes the contract, the glue and the screen design brief.
Reviews: Codex, Astra, Grok.

## Decisions for Sam

- [ ] Approve as written (recommended).
- [ ] Cheaper: reuse the Android screens on the iPhone too (Compose Multiplatform). About half the work, but it
      looks and scrolls less like an iPhone app.
- [ ] Stopgap first: install the old-style app with the old script. Half a day; Mac chats only, never tried with
      the new app, thrown away later.
