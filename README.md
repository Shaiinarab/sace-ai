# zceaai

**SACE Association Artificial Intelligence** — a free-to-deploy, no-KYC agentic AI gateway.

One runtime-agnostic core, two hosts, a flock of free-tier providers, and a keyless floor that
answers with **zero secrets**. Point any OpenAI-compatible client, a web page, or a Telegram bot at
it and get agentic answers online for free.

## Why

Most "free AI" requires a card, a KYC check, or a key that expires. zceaai inverts that: the
**Pollinations** bird needs no key at all, so a fresh deployment answers immediately; every other
bird is a free-tier OpenAI-compatible endpoint that activates the moment you add its optional key.
No provider is required for the gateway to work.

## Quick start (Node — the floor, no account, no card)

```bash
node src/adapters/node.ts          # Node 24+ (built-in TypeScript type stripping; no build)
curl -s localhost:8787/health
curl -s -X POST localhost:8787/agent -H 'content-type: application/json' \
     -d '{"prompt":"Say hi in 3 words"}'
```

## Deploy free (Cloudflare Workers)

```bash
npm ci
npm run deploy                    # Wrangler 4.177.0; check current account and provider limits first
npx wrangler secret put GROQ_API_KEY        # optional: activates the Groq bird
npx wrangler secret put TELEGRAM_BOT_TOKEN  # optional: enables the Telegram bridge
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET  # strongly recommended: signs webhook calls
npx wrangler secret put LEDGER_TOKEN        # optional: unlocks GET /ledger
```

Before going live, check the three that matter:

1. `TELEGRAM_WEBHOOK_SECRET` is set — otherwise anyone with the URL can send messages as the bot.
2. `LEDGER_TOKEN` is set (or you accept that `/ledger` returns `403`).
3. `GET /health` lists the providers you expect as `keyless: false` with a `cooldownUntil` of `0`.

```bash
curl -s https://<your-worker>.workers.dev/health | head -c 400
```

## Toolchain and local verification

- Node.js 24+
- TypeScript 7.1.2
- Wrangler 4.177.0
- `@types/node` 26.6.12

Run before deploying:

```bash
npm ci
npm run typecheck
npm test
npm run cf:dry-run
```

This is a Node/Cloudflare Worker API, not an HTML application; it has no Go or htmx layer. Do not add either merely for stack uniformity.

Provider free-tier limits, keyless access and availability are external policies and can change. A successful health check is a point-in-time result, not an SLA.

## OpenAI-compatible surface

Any OpenAI client works — Open WebUI, LibreChat, a Cursor-style editor, the `openai` SDK:

```bash
curl -s localhost:8787/v1/chat/completions -H 'content-type: application/json' -d '{
  "model": "zceaai-flock",
  "messages": [{"role": "user", "content": "Say hi in 3 words"}]
}'
```

| route | what it does |
|---|---|
| `GET /v1/models` | lists `zceaai-flock` plus every provider id |
| `POST /v1/chat/completions` | OpenAI chat shape; `stream: true` returns SSE with `[DONE]` |
| `POST /agent` | native shape, returns `answeredBy` and per-bird `attempts` |
| `GET /health` | providers, keyless flags, live cooldown state |
| `GET /ledger` | request history — **closed unless `LEDGER_TOKEN` is set** |

## Operating limits

A public free-LLM proxy needs a brake, otherwise one `while true` loop spends every provider's free
tier for the day and the bot answers "No provider answered" until tomorrow.

| guard | value | where |
|---|---|---|
| chat requests per client IP | 30 / minute | `core/ratelimit.ts` |
| telegram webhook per client IP | 120 / minute | `core/ratelimit.ts` |
| request body | 64 KB | `shared/app.ts` |
| a single provider call | 20 s, then the next bird | `core/providers.ts` |

- **Exceeded quota** → `429` with a `Retry-After` header and an OpenAI-shaped error body.
- **Provider timeout** → the fallback chain actually works. Without an `AbortSignal`, a provider that
  accepts the connection and never answers holds the request open until the platform kills it, and
  the other five birds never get a turn.
- **Rate limiting is per-isolate.** On Workers this is per edge population, not a global quota: a
  global counter needs a Durable Object or KV plus a network hop on every request. It still stops
  accidental loops and casual abuse, and guessing wrong costs a slightly generous limit, not an
  outage. The key is the **first** `X-Forwarded-For` hop; later hops are caller-controlled.
- **CORS is scoped to `/v1/*` only.** `/ledger` and `/health` deliberately return no
  `Access-Control-Allow-Origin`: a wildcard on `/ledger` would let any page on the internet read
  request history through a visitor's browser. `OPTIONS` is answered with `204` on the public
  surface so browser clients can preflight.

## Local secrets

Copy `.dev.vars.example` to `.dev.vars` (git-ignored). Every value is optional — with none of them
set, the keyless Pollinations bird still answers, `/ledger` stays closed, and the Telegram webhook
rejects unsigned updates.

## Telegram

Set `TELEGRAM_BOT_TOKEN`, point the webhook at `POST /telegram/webhook`, and every message becomes
an agent run that replies in the chat. Answers longer than Telegram's 4096-character limit are
split on paragraph boundaries.

Set `TELEGRAM_WEBHOOK_SECRET` as well: when it is present, every call must carry a matching
`X-Telegram-Bot-Api-Secret-Token` header. Without it, anyone who learns the URL can send messages
as the bot and spend the provider quota.

## Providers

| id | keyless | activates with |
|---|---|---|
| pollinations | yes | — (the zero-KYC floor) |
| groq | no | `GROQ_API_KEY` |
| gemini | no | `GEMINI_API_KEY` |
| openrouter | no | `OPENROUTER_API_KEY` |
| cerebras | no | `CEREBRAS_API_KEY` |
| nvidia | no | `NVIDIA_API_KEY` |

## Architecture

```
src/core/      runtime-agnostic engine (types, providers, flock, agent, ledger, cooldown)
src/shared/    one route table shared by every host
src/adapters/  node.ts (the floor) + workers.ts (the free edge)
src/telegram.ts
```

The core imports nothing from a runtime; every capability (fetch, clock, secrets) arrives as an
argument, so the same engine runs on Node and Workers without drift.

### The agent loop

A request is planned before it is answered: a model is asked for a JSON tool plan, the plan is
validated against the allow-list, and only the planned tools run — with the arguments the model
chose. A planner failure degrades to a plain answer; a tool failure becomes an observation, never
a failed request. `MAX_PLANNED_TOOLS` (2) and `MAX_OBSERVATION_CHARS` (1500) bound latency and
prompt growth.

### Cooldown

A bird that fails is parked with exponential backoff (30 s → 15 min, cleared on success). Without
it, one dead provider adds its full timeout to *every* request, because the flock dials in
priority order. `GET /health` exposes the live `cooldownUntil` per provider.

## Test

```bash
node --test test/*.test.ts
```

## AI-era learning, wants and llms.txt

- `AI-LEARNING.md` — use AI as a tutor and critic, not an answer machine.
- `wants/README.md` — open research and content tasks any AI assistant with web connections can fill.
- `wants/wants.json` — the same tasks in machine-readable form.
- `llms.txt` — short site map for AI assistants.
