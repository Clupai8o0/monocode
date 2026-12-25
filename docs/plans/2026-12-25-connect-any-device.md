# Connect any device

**In one line:** every machine and every phone connects out to one small server on the internet, and the server passes sealed messages between them. No Tailscale, no open ports, no other machine that has to be on.

Tappable drawing: [2026-12-25-iphone-phone-screens.html](2026-12-25-iphone-phone-screens.html) (tap the dots at the top, then plus). Status: approved by the owner on 25 December 2026, with Cloudflare for the live part. Step 1 is built and tested on this Mac. Nothing is online yet.

## Can Vercel and Neon do it?
Half of it. Use them for sign-in, and Cloudflare for the live connection.

| Job | Where | Why |
|---|---|---|
| Live connection between phone and machine | Cloudflare Durable Objects | It can stay open while nothing happens, and idle time is free. Phone and machine meet in one place |
| Sign-in, website, downloads | Vercel | Good at this |
| Accounts and device list | Neon | Good at this. Free to start |

Why not Vercel for the live part:
- It closes every connection after 5 minutes on the free plan and about 13 minutes on Pro.
- Phone and machine can land on different copies of the server, so it also needs Redis to join them.
- Memory is billed while a connection is open: about $15 a month for one copy that never sleeps. The free plan's memory lasts about 7 days. On Pro the $20 monthly credit would cover it, but leaves about $4.50 for everything else on the account.

## How it works
1. The machine connects out to the server and waits.
2. It shows a code. The phone scans it, and the two agree on their own keys.
3. From then on each message is sealed on one side and opened on the other.
4. The machine checks what this phone may do, then does it.
5. One scan is enough: the scanned computer passes on the codes of your other machines, sealed, and the phone connects to those too. A machine that is off connects when it's back. Removing the phone removes it everywhere.

The agents still run on the person's own machine, with that person's own Claude or Codex login. The machine must be on and awake.

## Safety
| Risk | Answer |
|---|---|
| The server is hacked, or its owner is curious | It can't open messages. It sees which devices are connected, when, and how big the messages are |
| Someone steals your sign-in | They see device names. To control a machine they need a new code from that machine |
| You lose the phone | Cut it off at the machine, or from another connected phone |
| A phone asks for too much | The machine decides. A phone can give up rights, never add them |
| Client work | Hidden folders are refused by the machine itself: not listed, opened, searched or named in a notification. One limit: an agent working in a folder you do share can still read other files on that machine |
| Someone floods the server | Limits per device and per account, and a monthly spending stop |

The sealing uses Noise, a published standard, with the crypto that ships with each system. Nothing home-made.

## Cost
| Who uses it | A month |
|---|---|
| Only you | $0 |
| 100 people, app open an hour a day each | About $17 on Cloudflare, plus Vercel's paid plan if the free one is too small |

These are worked out from the price lists, not measured.

## Steps
| # | You get | Done when |
|---|---|---|
| 1 | Your own machines from anywhere | On mobile data, with Tailscale and the Vivobook off: the phone lists the Mac's chats, answers an approval and starts a chat |
| 2 | Others can join by invite | Someone else signs in, connects their computer and starts a chat, and neither of you can see the other's devices |
| 3 | Open to everyone | The list below is done |

Step 1 needs no sign-in, because the code is enough. It starts by measuring the extra hop. Goals: a tap reaches the machine within 0.3 s, the saved list shows in 0.5 s, and a chat already on the phone opens in 0.15 s.

The new phone design comes between 1 and 2: see [the iPhone plan](2026-12-25-iphone-phone-first.md).

## Before it is open to everyone
- Sign in with Apple beside GitHub, and "delete my account" in the app. Apple requires both.
- A privacy page.
- The name: MonoCode is also the name of the open-source project this one is forked from. Ask them, or pick a new one.
- The terms of each agent: check that using your own login this way is allowed.
- A Mac download that opens without warnings, and a one-line install for Linux.
- A security check by someone outside the project.

## Main technical pieces
- **Server** (`relay/`, new): a Cloudflare Worker with one Durable Object per machine. It passes sealed messages by device and keeps none. Tests run on this Mac without an account.
- **Engine** (`host/`): an outgoing connection that feeds the same code as `/rpc`, after the rights check, so everything the engine can do works at once.
- **Phone core**: a second `HubTransport` next to the one in `HostClient.kt`, and a list of machines instead of one. Screens don't change for this.
- **Last seen** stays on Cloudflare. Writing it to Neon would keep the database awake and use up its free hours.
- **Notifications** go out from the same server, with no chat text.
- **Today's ways in** (SSH and Tailscale) keep working.

## Defaults taken
Apple and GitHub sign-in. Invite only at first. Free web addresses until there is a name. The terminal is off for phones.

## Sources (read 25 December 2026)
[Vercel WebSockets](https://vercel.com/docs/functions/websockets), [Vercel limits](https://vercel.com/docs/functions/limitations), [Vercel prices](https://vercel.com/docs/functions/usage-and-pricing), [Cloudflare prices](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Cloudflare WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), [Neon plans](https://neon.com/docs/introduction/plans), [Apple's rules](https://developer.apple.com/app-store/review/guidelines/).
