# monocode-relay

Cloudflare Worker that joins one machine and its phones in a room and forwards sealed records. It cannot read the records. An idle room hibernates, so it costs nothing while nobody is sending.

## Test

`npm run check` typechecks. `npm test` runs the relay in Miniflare.

## Local

`npm run dev` serves it at `http://127.0.0.1:8788`. A join key is optional. To require one, put `JOIN_KEY=...` in `.dev.vars`. That file is a secret, not config.

## Deploy

1. `npx wrangler login`
2. `CONNECTS` in `wrangler.jsonc` needs a `namespace_id` no other worker in the account uses. Any whole number will do.
3. To require a join key: `npx wrangler secret put JOIN_KEY`
4. `npm run deploy`
