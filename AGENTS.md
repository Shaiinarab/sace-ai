# Agent instructions — SACE AI gateway

## Project identity and deployment

This repository is the SACE AI gateway (package name zceaai; Worker/service name zceaai). Do not rename the deployed Worker, API model IDs or routes without an explicit migration plan. It is an independent SACE project, not an official representative of Zand Institute.

## Stack

- Node.js 24+
- TypeScript 7.1.2
- Wrangler 4.177.0
- @types/node 26.6.12
- Cloudflare Workers runtime; no Go or htmx layer

Cloudflare Workers types are maintained through the local Env interface in src/adapters/workers.ts. If bindings or compatibility flags change, review whether Wrangler-generated types are needed; do not re-add an unused global types package.

## Canonical architecture

- src/core/: runtime-agnostic provider, agent, rate-limit, cooldown and ledger logic.
- src/shared/app.ts: one route table shared by Node and Workers.
- src/adapters/node.ts: local Node host.
- src/adapters/workers.ts: Cloudflare Worker adapter and Env contract.
- src/telegram.ts: Telegram webhook handling.
- test/: regression and security tests.
- wrangler.toml: Worker name and compatibility date.

Do not duplicate route logic between adapters. Provider output and external search content are untrusted.

## Verification

```bash
npm ci
npm run typecheck
npm test
npm run cf:dry-run
```

Before deploying, inspect the diff, run the tests and verify the configured secrets in the target environment. Do not deploy or change secrets without an explicit user request.

## Security requirements

- Never commit or print provider keys, Telegram tokens, webhook secrets or LEDGER_TOKEN.
- Keep /ledger closed unless an explicit token is configured; do not weaken CORS.
- Preserve request-size limits, per-client rate limits, provider timeouts and cooldowns.
- Treat X-Forwarded-For as untrusted unless the platform's trusted proxy behavior is established.
- Do not expose secrets or raw provider errors to clients.
- Do not claim global rate limiting when the implementation is per-isolate.
- Do not claim a provider's free tier or no-KYC status without a dated source and a live test.

## Documentation

Update README.md when routes, deployment requirements, secret names or provider behavior change. Keep AI-LEARNING.md evidence-qualified. Keep tests aligned with the route and security contract.
