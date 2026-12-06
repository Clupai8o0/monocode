# Smoke scripts

Run a JSON script against a debug **MonoCode Smoke** build (`com.monocode.smoke` data dir).

## Run

```bash
node scripts/smoke.mjs tests/smoke/hello.json
```

Options:

- `--out <absolute-dir>` — proof output (default `.claude/proof/<name>/<timestamp>/`)
- `--no-build` — reuse an existing debug bundle
- `--keep-data` — skip deleting smoke app support dirs (second script on same profile)

## Step verbs

| `do` | Purpose |
| --- | --- |
| `waitFor` / `expect` | Poll until visible text appears |
| `expectNot` | Poll until text disappears |
| `click` | Click by visible text or CSS selector |
| `type` | Fill input/textarea/contenteditable |
| `press` | Dispatch key events |
| `snapshot` | Save PNG via `smoke_snapshot` |
| `wait` | Sleep `ms` |
| `mark` | Record ms since app launch |
| `measure` | Time from a nested click/type/press until expected text appears |
| `lag` | Sample main-thread stall over `ms` (`<name>.p95` / `<name>.max`) |
| `rss` | Record resident memory |
| `quit` | Write `result.json` and exit |

Optional `seed.localStorage` runs once, then reloads before steps.

## Proof

Each run writes `<outDir>/result.json`, step PNGs named in the script, and `fail-<i>.png` on failure.