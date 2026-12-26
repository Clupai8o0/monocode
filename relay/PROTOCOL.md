# Relay protocol, version 1

A machine (the engine in `host/`) and a phone (`phone/core`) each connect **out** to the relay. The relay joins them and
passes sealed records. It can't open them, and it stores none. This file is the contract for all three sides.

All integers are big-endian. "b64url" is base64url without padding. 32 bytes are 43 characters.

## 1. Names

| Name | What it is | Who has it |
|---|---|---|
| Machine key | X25519 key pair, made once | Private: machine. Public: its phones |
| Phone key | X25519 key pair, new for each machine | Private: phone. Public: the machine |
| Room secret | 32 random bytes, made once | Machine. Shown to the relay on connect |
| Room | b64url(SHA-256("monocode-relay-room/1\n" + room secret)) | Machine, its phones, relay |
| Code secret | 32 random bytes, works once, for 5 minutes | Machine, and the phone that scans it |
| Join key | Optional. A relay that has one only serves machines that send it | Relay, its machines |

The room says where to meet. It gives no access: that comes from the keys.

## 2. The code a machine shows

`monocode://connect?v=1&r=<relay>&i=<room>&m=<machine public key>&s=<code secret>&n=<name>`

- `r` is the relay's address without a path: `https://host[:port]`. `http://` only for a loopback address (tests).
- `i`, `m` and `s` are b64url, 43 characters each. `n` is only shown, never trusted. Values are percent-encoded.

## 3. Connecting to the relay

Both sides open a WebSocket. The relay refuses any request that has an `Origin` header (browsers) with 403.

| Side | Request | Notes |
|---|---|---|
| Machine | `GET /v1/machine` | `Authorization: Bearer <room secret, b64url>`, and `X-MonoCode-Join: <join key>` when the relay asks for one |
| Phone | `GET /v1/phone/<room>` | No credentials |
| Anyone | `GET /v1/health` | `{"ok":true,"protocol":1}` |

HTTP answers: 400 malformed, 401 missing or wrong join key, 403 `Origin` present, 404 other path, 405 other method,
426 not a WebSocket upgrade, 429 too many attempts from one address.

A room has at most one machine. A new machine connection replaces the old one: the relay closes the old socket with 4409,
and closes the room's phones with 4410. When a machine disconnects, its phones are closed with 4410.

### Close codes

| Code | To | Meaning |
|---|---|---|
| 4400 | either | Broken a rule in this file (text frame, wrong size, unknown type) |
| 4401 | phone | The machine doesn't know this phone (it says so under the seal first, section 5) |
| 4403 | phone | The code was used or has expired |
| 4404 | phone | No machine in this room now. The reason text is when it was last there (ms since 1970, decimal), or empty. An unknown room gets the same answer, with an empty reason |
| 4408 | phone | The machine closed it for being silent or too slow to start, or because the phone may see less now. Connect again |
| 4409 | machine | Replaced by a newer connection with the same room secret |
| 4410 | phone | The machine disconnected. Try again |
| 4413 | either | Message too large |
| 4429 | either | Too many phones in the room, or too many messages |

The relay can forge every close code, so a phone never deletes a pairing because of one.

## 4. Frames between relay and machine

Binary messages: `type (1) | connection (4) | payload`.

| Type | Direction | Payload |
|---|---|---|
| 1 OPEN | relay to machine | Empty. A phone connected. The relay picks a connection number not in use |
| 2 DATA | both | One record from or to that phone, 1 to 32,800 bytes |
| 3 CLOSE | both | Relay to machine: empty, the phone is gone. Machine to relay: a close code (2 bytes, 4000 to 4999) for the phone |

A frame for a connection that is already gone is ignored, not an error: the two sides can cross.

Between relay and phone each binary message is one record, nothing added.

Limits in the relay: 16 phones in a room; records up to 32,800 bytes; each phone may send, and get, a burst of 4,000 messages
and then 400 a second. A phone that goes over loses only its own connection (4429). In a full room, the oldest phone the machine
never sent anything makes way for a new one. Order is kept. The relay never answers for the other side, and never logs records, room secrets or join keys.

Both sides send WebSocket pings (every 25 s) to notice a dead connection. The relay doesn't act on pings.

## 5. Sealing

[Noise](https://noiseprotocol.org/noise.html) revision 34. The phone starts, the machine answers.

| Mode | First time (2) | After that (1) |
|---|---|---|
| Protocol | `Noise_IKpsk1_25519_ChaChaPoly_SHA256`, psk = code secret | `Noise_IK_25519_ChaChaPoly_SHA256` |

Prologue: the text `monocode-relay/1\n<mode>\n<room>` with mode `1` or `2`.

| # | From | Record |
|---|---|---|
| 1 | Phone | `version (1) = 1 | mode (1) | Noise message 1` |
| 2 | Machine | `version (1) = 1 | Noise message 2` |

Payloads are UTF-8 JSON, at most 4,096 bytes:

- Message 1: `{"name":"<phone name>"}` in mode 2 (up to 64 characters), `{}` in mode 1. Nothing else belongs there: message 1
  can be replayed.
- Message 2: `{"environmentId":"...","name":"<machine name>","device":"<id the machine gave this phone>"}`.
  In mode 1, for a phone key the machine doesn't know: `{"refused":"revoked"}`, and then it closes with 4401.

A phone believes it was removed only from that payload or from a BYE (section 6), because both are under the seal. A 4401
without one of them is like any other lost connection, and the phone tries again.

An X25519 result of all zeros ends the handshake. A code that is wrong, used or
expired: 4403. The one exception is a retry of a used code by the same phone key before it expires, which gets the same device
back, so a lost message 2 is harmless. The machine closes a connection that hasn't sent message 1 within 10 s (4408), and
serves nothing until it has opened one sealed record, which proves the phone holds the keys now.

After the handshake every record is one Noise transport message: `ciphertext | tag (16)`, no associated data, the nonce counts
up from 0 on each side. A record that doesn't open ends the connection.

## 6. Inside the seal

A record's plaintext is `kind (1) | stream (4) | payload`, payload up to 32,768 bytes.

| Kind | From | Payload |
|---|---|---|
| 1 REQUEST | phone | Part of a request, more to come |
| 2 REQUEST_END | phone | The last part |
| 3 RESPONSE | machine | Part of a response, more to come |
| 4 RESPONSE_END | machine | The last part |
| 5 CANCEL | phone | Empty. The phone no longer wants this answer |
| 6 ACK | both | Stream 0. Bytes received since the last ACK (4) |
| 7 BYE | machine | Stream 0. JSON `{"reason":"revoked" or "stopping"}`, then the connection closes. This one is sealed, so it is trusted |
| 8 PING | phone | Stream 0, empty. The machine answers with a PONG at once |
| 9 PONG | machine | Stream 0, empty |

- The phone picks stream numbers: 1, 2, 3 and up, in the order their first parts go out, never reused on a connection. Parts of
  different streams may mix.
- A request is the JSON body the engine takes on `POST /rpc`. A response is `status (2) | JSON body`, the same status and body
  `/rpc` would answer.
- **Flow control:** each side counts the payload bytes of kinds 1 to 4 it sent and hasn't seen acknowledged, and waits before going over
  256 KiB. The receiver sends an ACK once 64 KiB or more is waiting to be acknowledged. Other kinds don't count and never wait.
  The small window keeps an approval from queueing behind a long chat on a slow connection.
- Limits: 32 open requests, 8 MiB for a request, 16 MiB for all half-received requests together, 32 MiB for a response. Going
  over any of them ends the connection.
- The machine answers 503 instead of asking the engine when more than 64 requests are still being worked on, cancelled ones
  included, or when 64 MiB of answers wait for this phone.
- After CANCEL the machine may still finish a part it was sending. The phone ignores answers for streams it doesn't have.
- The machine closes a connection that sent nothing for 90 s (4408), so a connected phone sends a PING when it was silent for a
  while. A WebSocket ping can't tell it whether the machine is awake: the relay answers that one itself.

## 7. What a phone may do

The machine decides, per phone, on each request. See `host/access.ts`. Over the relay there is no bearer token: the phone's key
is its identity.

Every phone can read chats. The rest are rights, set when the code is made and changed later with `phones.allow` on the machine:

| Right | Adds |
|---|---|
| `chat` | send messages, answer approvals, start chats |
| `files` | open files |
| `edit` | change files, commit, push, delete chats |
| `full` | all of the above, plus add, clone and create projects, and terminals |
| `clients` | see this machine's client projects. `full` doesn't include it |

Client projects are those under `~/Documents/projects/upwork`. Without `clients` they are not there for the phone, whatever it asks.
`phones.allow {id, clients}` switches it, and `phones.allow {id, allow}` leaves it as it is. Switching it off also closes the phone's connection (4408), so an answer still on its way stops; the phone connects again. A folder hidden by hand stays hidden with it too. Each machine has its own switch: a code passed on (section 8) never has it, and a
MonoCode window shares client chats only with the engine on its own computer.

Taking `full` away, or removing the phone, ends its terminals and running copies.

A phone loses answers often. `git.action`, `projects.clone`, `projects.create` and a new `terminal.open` take a `commandId`:
asked again with the same one within a day, the machine doesn't do it again but gives the same answer.

`terminal.write {id, data}` may add both `writer` (a random string of 1–64 characters per open terminal) and `seq` (a safe
integer starting at 1 and increasing by one per new write), and a retry with the same writer and an equal or lower `seq`
gets `{}` without typing again.

`git.index` answers a `stamp`, and `git.action` with `commitAll` takes it as `stamp`. If the branch or a file changed in
between, nothing is committed.

## 8. One scan for several machines

A phone that is connected to one machine can get codes of the person's other machines through it, sealed like everything else.
The relay has no part in this. A MonoCode window that manages the machines carries the codes:

1. It asks the other machine for a code with the rights the phone has, without `clients` (`phones.code`), and gives the link to the first machine
   (`phones.offer`). That keeps the link in memory until the code runs out or the window found the phone
   there, and writes down that this phone got this code.
2. `chats.list` then has `offers: true` for that phone. The phone calls `phones.machines` for the links, joins each machine with
   a key of its own (sections 2 and 5), and calls `phones.machines {have: [{room, device}]}`. Only machines it was offered count.
   It uses the code of a machine it has already only when that machine refuses it, and asks for the links again when one does.
3. What the phone says is a hint. The window asks the other machine whether that device is there and who used the code
   (`phones.cancel`), and tells the first machine (`phones.checked`), which keeps the answer.
4. When the phone is removed on the first machine, that one lists in `phones.get` each device and each code that may lead to the
   phone elsewhere, until the window has followed them (`phones.remove` there, `phones.removed` here). So a phone that never said
   where it went is removed there too.

A phone keeps one key per machine and uses it again when it scans that machine's code once more, and a machine's name for a phone
comes from that key. So the phone stays the same device there, with the new code's name and rights, also after it left. An answer
that rests on the code alone, before the phone said where it went, is a guess (`phones.checked {guess: true}`) until it does.

A phone never calls `phones.offer`, `phones.checked` or `phones.removed`. A machine that phones were switched off on is left
alone, and a relay's join key is never passed on.
