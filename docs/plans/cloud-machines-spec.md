# Cloud machines, first slice: contract (16 Dec 2026)

Goal: from Settings → Connections, rent a Hetzner server, connect to it with the existing SSH host flow, run a Claude session on it, delete it. Plus quick picks for home-lab SSH aliases.

## Already in place (glue, branch `mc/cloud-machines`)

- `remote_ssh::SshTarget.identity: Option<SshIdentity { key_file, known_hosts_file }>` (camelCase in JSON: `identity.keyFile`, `identity.knownHostsFile`). When set, `ssh` runs with `-F none -i KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile=FILE`, so the user's SSH config and agent are ignored.
- `remote::start_ssh_job_prepared(app, placeholder_target, name, None, false, Some(PrepareTarget { run, on_failure }))` returns a job id. `run(&Arc<Job>) -> Result<SshTarget, String>` runs first inside the job thread (use `job.message(..)` for progress, check `job.cancelled`); then the normal bootstrap → pair → tunnel runs against the returned target. `on_failure(&str)` runs once if anything after that fails.
- The UI polls the job with the existing `remote_ssh_poll`, cancels with `remote_ssh_cancel`.
- `remote::forget_machines(app, |target| bool) -> Vec<machine id>` drops saved machines and their tunnels. `remote::ssh_targets(app) -> Vec<(machine id, SshTarget)>`.
- `remote_ssh::run_script(&target, HostPlatform::Unix, script, &job, &askpass)` runs a shell script over SSH (script on stdin). `job.askpass()` gives the askpass.

## Rust: `src-tauri/src/fork_cloud.rs` (new)

Hetzner Cloud API v1, base `https://api.hetzner.cloud/v1`, `Authorization: Bearer TOKEN`, JSON, via `ureq` (already a dependency). The client takes the base URL as a parameter so tests can point it at a fake server.

Store: `<app_data_dir>/cloud/cloud.json`, written atomically with mode 0600 (same pattern as `remote::write`). Per-server files in `<app_data_dir>/cloud/<local id>/` (dir 0700): `id_ed25519`, `id_ed25519.pub`, `host_ed25519`, `host_ed25519.pub`, `known_hosts`.

```jsonc
{ "hetznerToken": "...", "claudeToken": "...",
  "servers": [{ "localId": "uuid", "serverId": 123, "sshKeyId": 456, "name": "monocode-ab12cd",
                "ip": "203.0.113.7", "serverType": "cpx22", "location": "nbg1",
                "createdAt": 1765843200, "priceHourly": 0.0119, "currency": "EUR" }] }
```

Tauri commands (register in `lib.rs` next to the `remote::` ones, marked `// Fork`):

| Command | Args | Returns |
|---|---|---|
| `cloud_status` | none | `{ hasHetznerToken, hasClaudeToken, servers: CloudServerView[], unknown: {serverId,name,ip,serverType,location}[], apiError?: string }` |
| `cloud_save_tokens` | `hetznerToken?: string \| null, claudeToken?: string \| null` (null = keep, "" = clear) | `()`; a new Hetzner token is checked with `GET /locations` first, then must see every listed server (or, for one deleted in the console, its SSH key, which proves the same project). Changing or clearing the Hetzner token is refused while a create runs; clearing it is refused while servers are listed |
| `cloud_forget` | `serverId: number, force?: boolean` | `()`; drops a listed server only when Hetzner answers 404 `not_found` for it (deleted in the console). When Hetzner can't answer (no token, revoked token, network), the UI offers "Remove anyway", which sends `force`; it never skips a server Hetzner says exists |
| `cloud_offers` | `location: string` | `Offer[]` sorted by hourly price |
| `cloud_create` | `serverType, location, name?: string, repo?: string` | job id (string) |
| `cloud_delete` | `serverId: number` | `()` |
| `remote_ssh_hosts` | none | `string[]`: `Host` aliases from `~/.ssh/config` (and files it `Include`s, one level), no wildcards (`*`, `?`, `!`) |

- If the create reply was lost and the server can't be found by its `monocode-id` label, the job error says to check "Also on your Hetzner account" and the console.
- If setup fails and cleanup can't delete the server, the job error says so with the Hetzner id: the server stays listed when its record was saved, else the error says to delete it in the console.
- `CloudServerView = { serverId, name, ip, serverType, location, createdAt, priceHourly, currency, machineId?: string }`; `machineId` is the saved machine whose `ssh.identity.keyFile` is inside this server's dir.
- `unknown` = servers Hetzner lists with label `monocode=cloud` (`GET /servers?label_selector=monocode%3Dcloud`) that are not in the store, so nothing is billed unseen. Only when a Hetzner token is saved; API errors go to `apiError`, never fail the call.
- `Offer = { name, cores, memoryGb, diskGb, architecture, priceHourly, priceMonthly, currency }`: from `GET /server_types` (prices for that location, `price_hourly.gross` / `price_monthly.gross` as numbers) filtered by `server_types[].locations[]` (keep a type when its entry for that location has `available` not false and no `deprecation`). `GET /datacenters` returns 410 since 1 Oct 2026, so never call it. Skip deprecated types.
- Tokens are never returned to the renderer. Validate: Hetzner token 1-200 chars of `[A-Za-z0-9]`; Claude token 1-400 chars of `[A-Za-z0-9_-]`.
- `repo`: optional, must match `^https://[A-Za-z0-9.-]+/[A-Za-z0-9._/-]+$` (no `..`), max 300 chars.

`cloud_create` steps (inside `PrepareTarget.run`):
1. Needs both tokens, else error "Add a Hetzner API token and a Claude token first."
2. Make the dir; `ssh-keygen -q -t ed25519 -N "" -C monocode-cloud -f FILE` twice (user key, host key).
3. `POST /ssh_keys {name, public_key, labels:{monocode:"cloud"}}`.
4. `POST /servers {name: "monocode-<6 hex>", server_type, location, image: "ubuntu-24.04", ssh_keys:[id], user_data: cloud_init(..), labels:{monocode:"cloud"}, start_after_create:true, public_net:{enable_ipv4:true, enable_ipv6:true}}`. Save the server to the store at once (before waiting), with price from the offer.
5. Poll `GET /servers/{id}` every 2 s until `status == "running"` (3 min limit, stop on `job.cancelled`).
6. Write `known_hosts`: `IP ssh-ed25519 AAAA...` from the host public key.
7. Target = `monocode@IP`, port None, remote_port 3774, identity set. Every 5 s run `test -f /var/lib/cloud/instance/boot-finished && test -f /var/lib/monocode-cloud-ready && echo READY` over SSH until output has `READY` (10 min limit). Connection errors before that are retried, not fatal.
8. Send the Claude token over SSH (script on stdin, never in argv or user_data):
   write `~/.config/environment.d/60-monocode-cloud.conf` (0600) with `CLAUDE_CODE_OAUTH_TOKEN=...`, then `CLAUDE_CODE_OAUTH_TOKEN=... systemctl --user import-environment CLAUDE_CODE_OAUTH_TOKEN` so the host service started next inherits it.
9. Return the target. Job name: `name` or `"Hetzner <type> · <location>"`.

`on_failure`: delete the server and SSH key on Hetzner (best effort), drop it from the store, delete its dir.

`cloud_delete`: `DELETE /servers/{id}` (404 counts as done), `DELETE /ssh_keys/{id}`, `forget_machines` for targets whose key file is in its dir, delete the dir, drop from the store. Works for `unknown` servers too (no local files).

`cloud_init(user_pub, host_priv, host_pub, repo)` returns `#cloud-config` YAML:
- user `monocode`, bash, `ssh_authorized_keys: [user_pub]`, `lock_passwd: false` + `hashed_passwd: "*"` (no password, but not "locked": sshd with `UsePAM no` refuses key logins to locked accounts), no sudo
- `disable_root: true`, `ssh_pwauth: false`, `ssh_deletekeys: true`, `ssh_genkeytypes: [ed25519]`, `ssh_keys: {ed25519_private: |, ed25519_public: }`
- `packages: [git, curl, ca-certificates, tar]`
- `runcmd`: `loginctl enable-linger monocode`; as monocode: `curl -fsSL https://claude.ai/install.sh | bash`, `mkdir -p ~/work`, and if repo: `git clone --depth 50 REPO ~/work/NAME` (NAME = last path part without `.git`, shell-quoted); finally `touch /var/lib/monocode-cloud-ready`
- Never contains the Claude or Hetzner token.

Tests (`cargo test fork_cloud`): cloud_init content (user key, host key, no tokens, repo quoting); offer join from fixture JSON (available filter, price parse, deprecated skipped); token and repo validation; client against a fake HTTP server on `127.0.0.1:0` (std `TcpListener` thread) checking method, path, bearer header and body for create key / create server / delete; store round trip and 0600 mode; `remote_ssh_hosts` parser (aliases, wildcards skipped, `Include` one level, comments, multiple names per `Host` line).

## UI: `src/fork/cloud/`

- `cloudApi.ts`: typed `invoke` wrappers for the commands above.
- `CloudMachines.tsx`: one section rendered inside `ConnectionsSettings` under "Your machines".
  - Tokens: two password inputs (Hetzner API token, Claude token), with "Saved" when present and a Save button. Help: Hetzner token from Cloud Console → Security → API tokens (Read & Write); Claude token from running `claude setup-token` on this Mac.
  - New server: location select (`fsn1` Falkenstein, `nbg1` Nuremberg, `hel1` Helsinki, `ash` Ashburn, `hil` Hillsboro, `sin` Singapore; default `sin`), offers list from `cloud_offers` (radio rows: name, cores, RAM, disk, price per hour and about per month), optional name, optional public Git repo URL, "Create and connect" button. Shows the hourly price on the button.
  - Progress: poll `remote_ssh_poll` every 400 ms like `ConnectionsSettings` does; show `message`; Cancel calls `remote_ssh_cancel`. On success: notice "<name> is ready. Open folder on a machine → /home/monocode/work" and call `refreshRemoteMachines()`.
  - Servers list: name, type, location, IP, age, cost so far (`hours × priceHourly`, at least one hour), "Delete server" with an inline confirm (no `window.confirm`), then `cloud_delete` and `refreshRemoteMachines()`. `unknown` servers listed under "Also on your Hetzner account" with the same Delete.
  - Refresh `cloud_status` on mount and every 30 s.
- `ConnectionsSettings.tsx`: under the SSH address input, chips "From your SSH config:" from `remote_ssh_hosts`, click fills the address (home lab: vivobook, lenovo, pi). Machines with `ssh.identity` show "Cloud server" instead of `SSH · target`.
- Styling: copy the `input` / `button` class strings and the look of `ConnectionsSettings`. Few dividers.
- Tests (vitest, mock `@tauri-apps/api/core`): offers render and select, create calls `cloud_create` with the right args and polls, delete confirm flow, tokens never shown back, SSH config chips fill the address.

## Local VM test (no Hetzner account)

`BOOTSTRAP=1 scripts/cloud-e2e-local.sh` boots the same cloud-init in an OrbStack Ubuntu 24.04 VM (adding `openssh-server`, which Hetzner's image already has) and runs the real SSH steps: ready wait, pinned host key (a wrong one is refused), Claude token (file 0600, imported into the user manager), linger, host install, pairing, host service active with the token in its environment. The temp folder has a space in its name, like macOS "Application Support". Passed 16 Dec 2026 in 37 s.

## Speed checks (live test)

- Create → "Connected": under 4 min.
- First Claude reply on the server: under 30 s after send.
- Delete → gone from Hetzner list: under 30 s.
