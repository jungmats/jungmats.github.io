# ElevIQ booking gateway (Cloudflare Worker)

One Worker, two doors to the existing Apps Script booking backend:

- **HTTP API** for autonomous agents: `GET /slots`, `POST /book`, `POST /waitlist` (documented in `/llms.txt`)
- **MCP server** for connected assistants (Claude, etc.): `POST /mcp`, tools `list_slots` / `book_slot` / `join_waitlist`

Every booking that passes the gateway is stamped with attribution
(self-declared `via` field, User-Agent, Cloudflare verified-bot signal, and
— if the request is signed — a verified Web Bot Auth identity, see
`src/verify.js`), which the Apps Script stores in the Bookings sheet and
mentions in both emails. Rate limiting: 5 booking attempts/min/IP, 60 other
requests/min/IP.

The human booking page (`/booking/`) does **not** use the gateway — it
keeps talking to the Apps Script directly.

## Retries and AI Journeys Navigator (2026-12-09)

- **Idempotency.** `book_slot` takes an optional `idempotency_key` argument
  (REST `/book`: the `idempotency_key` field or an `Idempotency-Key` header)
  and passes it to the Apps Script, which answers a repeated key for the same
  slot with the earlier booking instead of booking twice. A retry after a
  timeout is therefore safe.
- **Structured results.** `list_slots` returns the slots as data
  (`structuredContent.slots`: `id`, `label`, `taken`, as `GET /slots`);
  `book_slot` returns `structuredContent` `{ success, slotId, label }`, or on
  failure `{ success: false, reason }` (`taken`, `unknown_slot`,
  `invalid_input`, `too_many_requests`, `write_not_confirmed`) with
  `isError: true`; `join_waitlist` likewise.
- **Forwarded attribution.** AI Journeys Navigator
  (journeys.eleviq.solutions, journey `book-call`) calls the MCP server on
  behalf of the agent it serves, so its own User-Agent says nothing about that
  agent. It sends `Authorization: Bearer <GATEWAY_SECRET>` and the agent's
  signals in `X-Agent-User-Agent`, `X-Agent-Verified-Bot` and
  `X-Agent-Signed`; only with the right secret does the gateway record those
  instead of the caller's own. The secret is the Apps Script's
  `GATEWAY_SECRET`, stored here with `npx wrangler secret put GATEWAY_SECRET`.

## Web Bot Auth (agent-readiness checklist 4.1)

Production port of the eleviq-lab Demo 1 pattern. `src/verify.js` checks any
`Signature`/`Signature-Input` headers against two trust tiers — our own
committed demo key (`keys/booking-agent.jwk.json`, published at
`https://eleviq.solutions/.well-known/http-message-signatures-directory`)
and a small allow-list of real operators (currently `chatgpt.com`, fetched
live). This is **additive**: unsigned requests work exactly as before; a
valid signature only adds a `signed_agent` field to attribution and a
`web_bot_auth` field to the API/MCP response.

Nonce replay protection needs a KV namespace that doesn't exist yet — see
the commented-out `[[kv_namespaces]]` block in `wrangler.toml` for the
one-time `wrangler kv namespace create` step. Until that's created,
signature verification still runs fully; only replay detection is skipped.

Test signing a request against this gateway (mirrors
`eleviq-lab/docs/reference/sign-request.mjs`):

```bash
node sign-request.mjs --url https://eleviq-booking-gateway.gateway-worker.workers.dev/book --send
```

(script + usage in this directory — see `sign-request.mjs`).

### Key validity and rotation

**The demo key expires on 4 December 2027** (`exp` 1827878400; valid from
`nbf` 1796342400 = 4 December 2026). After that, verifiers stop trusting
it. The `kid` is the key's RFC 7638 thumbprint, which is the `keyid` that
`web-bot-auth` puts in every signature.

To rotate (do it a few weeks before expiry):

1. Generate a new Ed25519 key pair as a JWK, and give it `kid` = its
   thumbprint, `use: "sig"`, `nbf` = now and `exp` = one year later (seconds).
2. Publish the public part **next to** the old key in
   `/.well-known/http-message-signatures-directory` (repo root), so both are
   valid during the overlap.
3. Replace `keys/booking-agent.jwk.json` with the new key (it's what
   `verify.js` checks locally and what `sign-request.mjs` signs with), deploy,
   and run the signing test above.
4. After the old key's `exp`, remove it from the directory.

## Site discovery files (`/.well-known/` on eleviq.solutions)

GitHub Pages serves files without an extension as
`application/octet-stream`, and agents that check the media type ignore
them. So this Worker is routed on exactly two paths of eleviq.solutions (see
`routes` in `wrangler.toml`) and serves them with the media types their
specs require:

| Path | Content-Type |
|---|---|
| `/.well-known/api-catalog` | `application/linkset+json` (RFC 9727) |
| `/.well-known/http-message-signatures-directory` | `application/http-message-signatures-directory+json` |

The content is bundled from the repo's `/.well-known/` files at deploy time,
so **after editing either file, redeploy this Worker**. A change pushed to
GitHub Pages alone won't be served.

## Deploy

```bash
cd booking/_gateway-worker
npm install           # one-time (installs web-bot-auth)
npx wrangler login    # one-time, opens the browser
npx wrangler deploy   # prints the *.workers.dev URL
```

The `_` prefix keeps this directory out of the published GitHub Pages
site (Jekyll skips underscore paths), same as `../_apps-script/`.

## Smoke test

```bash
BASE=https://eleviq-booking-gateway.gateway-worker.workers.dev
curl $BASE/                # API self-description
curl "$BASE/slots?lang=en" # slot list from the live backend
# MCP handshake:
curl -X POST $BASE/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}'
```

Full attribution requires the extended `../_apps-script/Code.gs`
(version `2026-09-18-signed-agent-attribution`) to be pasted into the Apps
Script project and redeployed; until then bookings via the gateway work
but the attribution fields are ignored. Also add the fourth header cell
`Signed Agent` (after `Via | Agent UA | Verified Bot`) to the Bookings and
Waitlist sheets — that column is new, for Web Bot Auth.
