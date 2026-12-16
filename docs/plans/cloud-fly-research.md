Fly.io is not the cheapest when idle: a Fly box with a 20 GB volume costs about US$7-9/month at 2.5 h/day, while Hetzner delete-plus-snapshot costs about €1-2 (unconfirmed price), so Fly wins only on start speed and convenience, not price.

# Fly.io Machines for MonoCode cloud machines (research, 16 Dec 2026)

## 1. Prices (official pricing page, iad base rates)

| Preset | Per hour | Per month (always on) |
|---|---|---|
| shared-cpu-1x, 256 MB | $0.0030 | $2.19 |
| shared-cpu-2x, 512 MB | $0.0061 | $4.39 |
| shared-cpu-4x, 1 GB | $0.0122 | $8.78 |
| shared-cpu-2x, 2 GB | about $0.0183 | $13.39 |
| performance-1x, 2 GB | $0.0458 | $33.00 |
| performance-2x, 4 GB | $0.0917 | $66.00 |
| performance-4x, 8 GB | $0.1833 | $132.01 |

- Extra RAM costs $6.00 per GB per month on any preset.
- Billing is per second while running; the page lists only hourly rates.
- Sydney (`syd`) has a region multiplier of 1.269 (performance-1x is $41.89/month there).
- That the multiplier also applies to added RAM and volumes is unconfirmed.
- Stopped or suspended Machine: $0.15 per GB per month for the root filesystem only.
- Volumes: $0.15 per GB per month of provisioned size, attached or not.
- Volume snapshots: $0.08 per GB per month of data stored, first 10 GB free each month.
- Dedicated IPv4: $2/month; shared IPv4 and IPv6 are free.
- Egress: $0.04/GB from Asia Pacific and Oceania; inbound is free.
- Free allowance: $5 of usage a month once a card is added (Free plan; $1 credit with no card).

## 2. Stop vs suspend

| | Stop | Suspend |
|---|---|---|
| Memory and processes | Lost; next start is a cold boot | Saved (CPU, RAM, open files); resumes where it left off |
| Root filesystem | Reset to the image by default | Kept, even if resume falls back to a cold boot |
| Volumes | Kept | Kept |
| Start time | About 2+ s cold start | A few hundred ms |
| Size limit | None | Machines of 2 GB RAM or less; no swap; no schedule |
| Billing while idle | Root fs only, $0.15/GB/month | Same |

- Suspend is "not guaranteed": a deploy, host migration, maintenance, snapshot loss or passing the suspension threshold gives a cold boot instead.
- Stopping a suspended Machine throws away its snapshot.
- TCP state is kept inside the VM, but the far side (our SSH client, Anthropic/OpenAI APIs) may have closed the connection, so expect `ECONNRESET` and design for reconnect.
- Our host and an agent CLI mid-turn would survive in RAM, but the agent's in-flight HTTPS request to the model API would likely fail and need a retry (inferred, not tested).
- The clock can lag a few seconds after resume until NTP syncs, and some logs can be lost.
- 2 GB RAM is tight for Claude Code or Codex plus Node and a build, so suspend limits us to small boxes.

## 3. SSH with our own sshd

| Option | Cost | Needs | Works without flyctl? |
|---|---|---|---|
| sshd in our image, `[[services]]` TCP port 22 on a dedicated IPv4 | $2/month | Service config; key auth | Yes, plain SSH |
| sshd on shared IPv4 | Free | Unconfirmed: shared IPv4 is meant for HTTP/TLS, raw TCP likely needs dedicated IPv4 or IPv6 | Yes over IPv6 (free) if the user has IPv6 |
| WireGuard peer to the private network (6PN) | Free (no price listed) | `fly wireguard create` once (API equivalent unconfirmed); app listens on the 6PN address | Yes, any WireGuard client, but the user must install WireGuard |
| `fly proxy` | Free | flyctl installed | No |

- The simplest path is sshd on port 22 through a public IPv6 (free) or dedicated IPv4 ($2), then our normal SSH port-forward to 127.0.0.1:3774.
- Traffic over 6PN bypasses Fly Proxy, so auto-start does not fire on it unless we use a Flycast address.

## 4. Machines API

- Auth: `Authorization: Bearer <FLY_API_TOKEN>`; base host is `api.machines.dev` (host from Fly docs generally; the API page uses a variable, so unconfirmed there).
- Create: `POST /v1/apps/{app}/machines` with `config.image` (app must exist first).
- Start, stop, suspend: `POST /v1/apps/{app}/machines/{id}/start|stop|suspend`.
- Delete: `DELETE /v1/apps/{app}/machines/{id}?force=true`.
- Wait: `GET .../{id}/wait?state=started|stopped|suspended|destroyed&timeout=60` (`instance_id` required for stopped).
- Auto-stop and auto-start are set per service, and the docs show them on raw TCP `[[services]]`, so SSH on a public IP should qualify.
- How "idle" is judged for a long-lived TCP connection is not documented (unconfirmed); an open SSH session probably keeps it running.
- A Machine can stop itself by exiting its main process (with restart policy `no`), or suspend itself via the `/.fly/api` Unix socket with no token.
- It is woken by `POST .../start` from our app, or by Fly Proxy on an incoming connection if auto-start is on.

## 5. Persistence

- By default, a stopped-then-started Machine is reset to its image, so repos and node_modules on the root fs are lost.
- `config.guest.persist_rootfs` (`never`, `restart`, `always`) keeps the root fs across restarts; exact semantics are not spelled out (unconfirmed).
- Safe pattern: put `/home` on a 20 GB volume at $3.00/month (iad rate).
- Volume snapshots cost $0.08/GB/month beyond the free 10 GB.

## 6. No systemd

- The image's entrypoint runs under Fly's own init, which reaps zombies and forwards signals (from general Fly docs; unconfirmed on a 2026 page).
- Run the host and sshd under a small supervisor such as s6-overlay, supervisord, or tini plus a shell script.
- Do not rely on `systemctl`; our install script must start the host directly.
- Stop sends SIGINT by default, then SIGKILL after the timeout, so the host should save state on SIGINT.

## 7. Region

- `syd` (Sydney) is the only Oceania region; it has a WireGuard gateway.
- Melbourne to Sydney is roughly 10-15 ms round trip (general knowledge, unconfirmed).
- Hetzner has no Australian region; its nearest is Singapore, about 90-100 ms from Melbourne (unconfirmed).

## Verdict: 2.5 h/day (75 h/month), 20 GB disk

Assumptions: 4 GB RAM where allowed, syd multiplier 1.269 applied to everything, 730 h per month.

| Option | Arithmetic | Monthly |
|---|---|---|
| (a) Fly stop-when-idle, shared-cpu-2x 4 GB | Compute ($4.39 + 3.5 GB x $6) x 1.269 = $32.22/730 h = $0.0441/h x 75 h = $3.31; 20 GB volume $3.00 x 1.269 = $3.81; rootfs ~2 GB x $0.15 = $0.30 | about $7.40 (+$2 with dedicated IPv4) |
| (b) Fly suspend, shared-cpu-2x 2 GB (2 GB cap) | $13.39 x 1.269 = $16.99/730 = $0.0233/h x 75 = $1.75; volume $3.81; rootfs $0.30 | about $5.90 (+$2 IPv4) |
| (c) Hetzner delete + snapshot, ~4 vCPU 8 GB | ~€0.0104/h x 75 = €0.78; 20 GB snapshot x ~€0.011 = €0.22; IPv4 only while it exists | about €1.00-1.50 (prices unconfirmed) |
| (d) Hetzner left running, same box | ~€6.50 + IPv4 ~€0.60 | about €7.10 (unconfirmed) |

- Cheapest: (c) Hetzner delete-plus-snapshot, by about US$5/month, but each start means creating a server from a snapshot (about 1-2 minutes, unconfirmed) and a new IP and host key.
- Fastest to resume: (b) Fly suspend, in under a second with processes intact, but capped at 2 GB RAM and not guaranteed.
- Best balance on Fly: (a) with a performance or 4 GB shared box and `/home` on a volume, 2-3 s cold start, about $7-9/month.
- (d) is the simplest and comparable in price to Fly, but it sits in Singapore or Europe, far from Melbourne.
- Fly's real edge over Hetzner is the Sydney region and seconds-not-minutes start, not idle cost.

## Sources

- https://docs.fly.io/about/pricing
- https://fly.io/pricing?view=full
- https://docs.fly.io/reference/suspend-resume
- https://docs.fly.io/launch/autostop-autostart
- https://docs.fly.io/networking/private-networking
- https://docs.fly.io/machines/api/machines-resource
- https://docs.fly.io/reference/regions
