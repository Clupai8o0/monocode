# iPhone app: made for the phone, with the Mac's features

**In one line:** the phone gets its own design for one hand, does what the Mac does, and reaches each machine from anywhere through one small server.

Tappable drawing: [2026-12-25-iphone-phone-screens.html](2026-12-25-iphone-phone-screens.html). Status: layout picked by the owner (buttons at the bottom, less like the Mac). Steps 1 to 3 are built and tested on this Mac and the simulator. They still need the server online and a try on the real iPhone.

## Decisions
1. **First screen:** picked by the owner: cards you can answer right there.
2. **Mac link:** picked by the owner: straight to the Mac, so it works with the Vivobook off, but the Mac must be awake. Anyone should be able to connect their own devices, so the link is a small server on the internet, not Tailscale: see [Connect any device](2026-12-25-connect-any-device.md).

## Where each Mac feature lives
| On the phone | Holds |
|---|---|
| **Chats** (first screen) | Every machine's chats in one list: what needs you, what is working, what is done. Search |
| **New chat** (round button) | Project, machine, model, effort, worktree, photo, voice |
| **In a chat** | Allow and Deny, model and effort, changes, files, terminal, checklist, worktree, skills, pin, rename, archive |
| **Projects** | Chats, changes, files, commit and push, terminal |
| **Monos** | One conversation per Mono |
| **More** | Machines and Hetzner, Inbox, Usage, Notes, Automations, Learn, Play, Settings |
| **Lock screen** | What is running, and Allow or Deny |

Left on the Mac: split panes, tabs, window looks and keyboard shortcuts. They need a big screen or a keyboard.

## Today
| Machine | From the phone today | Missing |
|---|---|---|
| Mac | Nothing: sharing was never switched on. Switched on, it needs the Vivobook running, and shows only recent chats | A direct link; starting chats; files and changes |
| Vivobook | Full chats, when it is on | Files, changes, commit |
| Pi | Same as Vivobook, but only instead of it: the phone holds one machine | Several machines at once |
| Hetzner | Nothing: the Mac creates servers and is the only one that can reach them | A link from the phone; create and delete |

## Steps
**The goal (owner, 26 December 2026):** leave the Mac at home and keep working from the phone alone: add projects, start chats, run them with full permissions, on the Mac, the Vivobook, the Pi or in the cloud.

Each step is finished and tried on the real iPhone before the next.

| # | You get | Done when |
|---|---|---|
| 1 | All machines at once, from anywhere, with one scan ([plan](2026-12-25-connect-any-device.md)) | Mac, Vivobook and Pi chats in one list. Answer an approval and start a chat on the Mac from the phone, on mobile data, with Tailscale and the Vivobook off. One machine off never slows the others |
| 2 | The new design: Chats, Projects, New chat, the chat screen | Matches the drawing on the iPhone, with large text and VoiceOver too. Everything you use often is in thumb reach |
| 3 | Full control: add or clone a project, files, changes, commit, push, pull request, terminal | On mobile data: clone a project onto the Vivobook, let a chat with full access change it, read the changes, push. A phone gets this only when you switch it on at the computer |
| 4 | Machines that set themselves up | A machine is ready after one press on the Mac: MonoCode installs, updates, and starts by itself after a restart |
| 5 | Lock screen: what is running, Allow and Deny | Answer an approval with the app closed |
| 6 | Cloud servers from the phone | Create a Hetzner server, chat on it, delete it, all from the phone. Price shown before creating |
| 7 | Copy a project from one machine to another ([draft](2026-12-26-share-between-machines.md)) | A chat on the Mac copies its project to the Vivobook and carries on there |
| 8 | Others can join by invite ([plan](2026-12-25-connect-any-device.md)) | Someone else signs in and connects their own computer |
| 9 | Monos, Inbox, Usage, Notes, Automations, Learn, Play | Each one works from the phone, one at a time |

Until its step is done, a button is left out, not shown dead.

**Speed:** saved list on screen in 0.5 s, chat open in 0.15 s (now 0.09 to 0.11 s), a tap answered in 0.1 s, scrolling no worse than now.

## Safety, before step 1 ships
- **Phone-only rights.** A phone gets a smaller set of rights than a computer, checked on the machine, not in the app. Projects, commits and the terminal are added in step 3, switched on per phone at the computer.
- **Client projects don't appear unless you switch them on for that phone**, at the computer (your call, 26 Dec 2026; off to start with, one switch per computer). While off, the Mac itself refuses them: not listed, not opened, not searchable, not in a notification. Tests cover every call the phone can make.
- **Pairing codes stay in the iPhone's Keychain**, one per machine, and each can be cancelled alone.
- **Allow on the lock screen needs the phone unlocked** (Face ID).
- **No agent logins or secrets move between machines.**

## Main technical pieces
- Phone core (`phone/core`): from one pairing to a list of machines, each with its own connection, cache and state.
- Engine (`host/`): rights per paired device; the client-project check on every call, not only in `node-mirror.ts`.
- Mac: publish window chats to its own local engine (blocked today in `phoneHub/settings.ts`), without listing them twice.
- iPhone screens (`phone/ios`): tabs instead of one stack of screens; the system's own tab bar, sheets and search, so iOS 26 gives the glass look and iOS 18 still works.
- Lock screen: Apple's push service, with no chat text in the message; the phone fetches the text from the machine.
- Hetzner: new servers connect to the same server as every other machine; create and delete move from the desktop code (`cloud_machines.rs`) to something the phone can reach.
- Not in the engine yet: terminal, Monos, Inbox, Notes, Automations, cost. Step 3 adds the terminal, step 9 the rest.

## Needed from the owner
- Step 1: a free Cloudflare account when it goes live. Vivobook and Pi switched on for the last test.
- Always: the Mac plugged in with its lid open while you're out, or it falls asleep. A keep-awake app's timer must not run out either: some put the Mac to sleep when it does.
- Step 5: an OK to set up push with the Apple developer account.
- Step 6: a Hetzner token and an OK to spend.
- Step 8: Vercel and Neon projects.

## Who builds
GPT-6.3 Astra first, the other subscription models when it is out. Claude writes the contract, joins the pieces and tests on the iPhone. The rights and client-project checks get a second review by a different model.
