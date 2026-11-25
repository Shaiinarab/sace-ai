# zceaai

**Zand-Ce Association Artificial Intelligence** — a free-to-deploy, no-KYC agentic AI gateway.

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
node src/adapters/node.ts          # Node 23.6+ (Node 26 strips TS; no build)
curl -s localhost:8787/health
curl -s -X POST localhost:8787/agent -H 'content-type: application/json' \
     -d '{"prompt":"Say hi in 3 words"}'
```

## Deploy free (Cloudflare Workers)

```bash
npx wrangler deploy                # workers free tier, no card for the keyless floor
npx wrangler secret put GROQ_API_KEY        # optional: activates the Groq bird
npx wrangler secret put TELEGRAM_BOT_TOKEN  # optional: enables the Telegram bridge
```

## Telegram

Set `TELEGRAM_BOT_TOKEN`, point the webhook at `POST /telegram/webhook`, and every message becomes
an agent run that replies in the chat.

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
src/core/      runtime-agnostic engine (types, providers, flock, agent, ledger)
src/shared/    one route table shared by every host
src/adapters/  node.ts (the floor) + workers.ts (the free edge)
src/telegram.ts
```

The core imports nothing from a runtime; every capability (fetch, clock, secrets) arrives as an
argument, so the same engine runs on Node and Workers without drift.

## Test

```bash
node --test test/*.test.ts
```