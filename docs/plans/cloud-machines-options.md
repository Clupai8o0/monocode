# Cloud machines: options (16 Dec 2026)

**Answer:** add a "Cloud machine" button that rents a Linux VM by API, installs the MonoCode host on it, then reuses the SSH remote flow we already ship. Start with Hetzner. Stop or delete it when idle.

## What already exists

- `docs/remote-access.md`: any SSH box becomes a machine. The host installs itself, pairs, and runs all 11 harnesses. Sessions outlive the desktop.
- Vivobook hub serves the phone app, so the phone can already reach a host.
- Missing: making the box. Today someone has to create the VM, add SSH, install and log in to each CLI.

## Where to rent the box

| Option | Fit | Cost (approx.) | Catch |
|---|---|---|---|
| **Hetzner Cloud** (recommended) | Real VM, systemd, simple API, hourly billing, delete any time | Cheapest real VM; ~30-38% price rise on 15 Jun 2026 | Cheap CX/CAX types often "unavailable" Sep-Oct 2026; fall back to CPX |
| DigitalOcean / Vultr | Same shape as Hetzner | ~2x Hetzner | Second adapter, same code path |
| Fly.io Machines | Per-second billing; stopped machine costs only disk | Low when idle | Container, no systemd (host runs detached, no auto-restart); suspend only up to 2 GB RAM |
| AWS / GCP spot | Big machines, cheap spot | Cheap compute, more setup | IAM, VPC, spot can vanish mid-turn |
| E2B / Daytona sandboxes | Built for agents | ~$0.05 per vCPU-hour | Time limits, no long-lived service; Daytona open source stopped Jun 2026. Poor fit for hours-long sessions |
| Home lab (have it) | Free, already set up | $0 | Only when the lab is up; cloud is the backup and the "need a bigger box" case |

## How "on the go" would work

1. Phone or desktop: **New cloud machine** → pick size, region, repo.
2. Desktop or hub calls the provider API with a stored API token (never on the phone).
3. cloud-init on first boot: create user, add our SSH key, join Tailscale with an ephemeral key, install git and the harness CLIs.
4. Desktop runs the existing **Connect through SSH** flow over Tailscale: host package, pairing, service.
5. Clone the repo with a short-lived, repo-scoped GitHub token.
6. Sessions run as normal remote sessions.
7. Idle rule: host reports no running turns for N minutes → snapshot and delete (or power off). Daily cost cap.

## The hard part: logging the CLIs in

| Harness | Way in on a fresh VM | Risk |
|---|---|---|
| Claude Code | `claude setup-token` on the Mac, pass `CLAUDE_CODE_OAUTH_TOKEN` (1 year) | Inference only (no Remote Control); several open 401 reports; test first |
| Codex | `codex login --device-auth`, or copy `auth.json` | Copying a live login to a rented box |
| Others (DeepSeek, Kimi, OpenRouter) | API keys | Keys on a rented disk |

So secrets land on a machine we don't own. Rules I'd apply:
- Personal and open folders only. Never client folders (Upwork, Panoptic) on day one.
- Secrets sent at boot over SSH, kept in memory or a 0600 file, removed on delete.
- No public SSH port: Tailscale only.

## Suggested first slice

- One provider (Hetzner), one size, one region.
- Create → connect → run one Claude session → delete, from the desktop.
- Phone button and idle auto-delete after that.
- Speed check: VM ready to first reply in under 3 minutes.

## Decided (16 Dec 2026)

| Target | Verdict | Detail |
|---|---|---|
| Hetzner | Build first: create → connect → delete from Settings | `cloud-machines-spec.md` |
| Fly.io | Not cheaper when idle (~US$7-9/mo vs Hetzner ~€1-2 with delete + snapshot); faster start and a Sydney region | `cloud-fly-research.md` |
| Home lab | Free; already works as SSH machines. Settings now offers your `~/.ssh/config` hosts (vivobook, lenovo, pi) as one-click picks | Needs Tailscale on |
| RunPod (17 Dec) | Skip. CPU pods ~US$0.03-0.04 per vCPU-hour: ~US$13-16/mo at 2.5 h/day with a 4 vCPU pod and a 20 GB disk kept while stopped ($0.20/GB/mo), ~10x Hetzner. Containers (no systemd, no cloud-init), SSH keys only from the account's key list. Its edge is GPUs, which a Claude box doesn't need | runpod.io/pricing, docs.runpod.io/api-reference-v2/pods/create-a-pod |
| Oracle Always Free (17 Dec) | Only US$0 cloud box: Arm, 2 OCPU / 12 GB since a 2026 cut (secondary sources). Idle boxes are reclaimed after 7 days below 20% use, unless the account is upgraded to pay-as-you-go (unverified). Not built; would need its own adapter | oracle.com/cloud/free |

Owner prefers the cheapest option (17 Dec 2026). Order: home lab ($0) → Hetzner delete-when-idle (~€1-1.50/mo) → Oracle free if a $0 always-there box is wanted.

## Open questions

- Delete on idle (cheapest, fresh each time) or power off (keeps installs, still pays for disk)?
- Whose provider account and budget cap?
- Is the phone allowed to start machines, or only the desktop?

Sources: Hetzner price changes (docs.hetzner.com/general/infrastructure-and-availability/price-adjustment), Hetzner availability (bitdoze.com/hetzner-cloud-cost-optimized-plans), Fly billing and suspend (fly.io/docs/about/billing, fly.io/docs/reference/suspend-resume), Claude headless auth (code.claude.com/docs/en/team), sandbox pricing (blaxel.ai/blog/ai-sandbox-pricing).
