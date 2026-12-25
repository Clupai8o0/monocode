# iPhone app: looks like the Mac, controls every machine

**In one line:** the phone shows the Mac's own screens one column at a time, and talks straight to each machine instead of through one hub.

Drawings: [2026-12-25-iphone-mac-screens.html](2026-12-25-iphone-mac-screens.html). Status: waiting for the owner's pick. Nothing is built yet.

## Today
| Machine | From the phone today | Missing |
|---|---|---|
| Mac | Nothing: sharing was never switched on. Switched on, it needs the Vivobook running, and shows only recent chats | A direct link; starting chats; files and changes |
| Vivobook | Full chats, when it is on | Files, changes, commit |
| Pi | Same as Vivobook, but only instead of it: the phone holds one machine | Several machines at once |
| Hetzner | Nothing: the Mac creates servers and is the only one that can reach them | A link from the phone; create and delete |

## Decisions
1. **Layout:** A, one column at a time (recommended), B or C.
2. **Mac link:** straight to the Mac over Tailscale, the private network the phone is already on (recommended). It works with the Vivobook off, but the Mac must be awake. The other way is through the Vivobook, as now.

## Steps
Each step is finished and tried on the real iPhone before the next.

| # | You get | Done when |
|---|---|---|
| 1 | All machines at once, the Mac direct | Mac, Vivobook and Pi chats in one list. Answer an approval and start a chat on the Mac from the phone with the Vivobook off. One machine off never slows the others |
| 2 | The Mac's look, in the picked layout | Side by side with the Mac, same icons, order, wording and colours |
| 3 | Files, changes, commit, worktrees | Read a diff and commit from the phone on each machine |
| 4 | Hetzner | Create a server, chat on it, delete it, all from the phone. Price shown before creating |
| 5 | Monos, Inbox, Notes, Automations, usage, terminal | Each one works from the phone, one at a time |

Until its step is done, a button is left out, not shown dead.

**Speed:** saved list on screen in 0.5 s, chat open in 0.15 s (now 0.09 to 0.11 s), a tap answered in 0.1 s, scrolling no worse than now.

## Safety, before step 1 ships
- **Phone-only rights.** A phone gets a smaller set of rights than a computer, checked on the machine, not in the app. Files and commits are added in step 3.
- **Client projects never appear.** The Mac itself refuses them: not listed, not opened, not searchable. Tests cover every call the phone can make.
- **Pairing codes stay in the iPhone's Keychain**, one per machine, and each can be cancelled alone.
- **No agent logins or secrets move between machines.**

## Main technical pieces
- Phone core (`phone/core`): from one pairing to a list of machines, each with its own connection, cache and state.
- Engine (`host/`): rights per paired device; the client-project check on every call, not only in `node-mirror.ts`.
- Mac: publish window chats to its own local engine (blocked today in `phoneHub/settings.ts`), without listing them twice; a Tailscale address that follows the engine when its port changes.
- Hetzner: new servers join Tailscale; create and delete move from the desktop code (`cloud_machines.rs`) to something the phone can reach.
- Not in the engine yet: terminal, Monos, Inbox, Notes, Automations, cost. Step 5 adds them.

## Needed from the owner
- Step 1: Vivobook and Pi switched on.
- Step 4: a Hetzner token, a Tailscale key, and an OK to spend.

## Who builds
GPT-6.3 Astra first, the other subscription models when it is out. Claude writes the contract, joins the pieces and tests on the iPhone. The rights and client-project checks get a second review by a different model.
