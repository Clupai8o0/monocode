# Agents copy projects between your machines

**In one line:** an agent on one of your machines can put a project, and what it knows about it, on another one, and carry on there.

Status: asked for by the owner on 26 December 2026. A draft: nothing is built. It comes after the phone cards and the connection server, because it uses the same connection.

## What you could say
- "Copy this project to the Vivobook and run the long tests there."
- "Bring back what the Pi changed."
- "Continue this chat on the server."

## What gets copied
| Thing | Copied | How |
|---|---|---|
| Code, with its history | Yes | Git, straight between the machines, so it also works without GitHub |
| Changes not committed yet | Yes | On a branch of their own. The other machine's work is never overwritten |
| The chat so far | Yes | A short handover, with the full chat beside it to look things up |
| Project notes, instructions and skills | Yes | The ones that belong to the project |
| `.env` files, passwords, agent logins | Never | Each machine keeps its own. The agent is told which ones are missing |
| Client projects | Never | Refused by the machine that has them |

## What exists already
- A new Hetzner server can clone one web address when it is made.
- Settings, and some chats, already sync between machines.
- Missing: copying a project to a machine that is already connected, in either direction, and a way for an agent to ask for it.

## Safety
- **Off until you switch it on**, per machine, with sending and receiving apart.
- **The first copy of a project to a machine asks you**, also on the phone as a card. After that the same pair doesn't ask again.
- **Both machines check**, not the agent. A web page that tricks an agent can't send a project to a machine you didn't allow.
- **Every copy is listed**: what, from where, to where, which chat asked.

## Steps
| # | You get | Done when |
|---|---|---|
| 1 | An agent copies a project to another machine and starts a chat there | A project with uncommitted changes arrives complete, a test run there passes, and a client project is refused |
| 2 | Changes come back | Work from both sides is joined, and a clash is shown, not overwritten |
| 3 | The chat's context goes along | The new chat answers a question only the old one knew |
| 4 | Machines do it without the Mac | It works with the Mac asleep |

Until step 4 the Mac passes the copy on, because it is the one that knows all the machines.

## To settle before building
- Ask once per project and machine (the draft above), or every time?
- `.env` files stay behind. Is a list of what is missing enough?
