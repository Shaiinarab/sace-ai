// Hardening: rate limiting, body cap, CORS scoping, and provider timeouts.
import { test } from "node:test";
import assert from "node:assert/strict";

import { handleRequest } from "../src/shared/app.ts";
import type { HostEnv } from "../src/shared/app.ts";
import { createRateLimiter, clientId } from "../src/core/ratelimit.ts";
import { PROVIDERS, PROVIDER_TIMEOUT_MS } from "../src/core/providers.ts";

function host(overrides: Partial<HostEnv> = {}): HostEnv {
  return {
    env: {},
    // Every provider fails instantly, so tests exercise routing rather than
    // the network.
    fetch: async () => {
      throw new Error("offline");
    },
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

const post = (body: unknown) => JSON.stringify(body);

// ---------------------------------------------------------------------------
// Rate limiter in isolation
// ---------------------------------------------------------------------------

test("limiter allows up to the limit then blocks", () => {
  const limiter = createRateLimiter({ limit: 3, windowMs: 1000 });
  const results = [0, 1, 2, 3].map((i) => limiter.check("k", i));
  assert.deepEqual(results.map((r) => r.allowed), [true, true, true, false]);
  assert.equal(results[3]!.remaining, 0);
  assert.ok(results[3]!.retryAfter >= 1);
});

test("limiter frees up once the window passes", () => {
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000 });
  assert.equal(limiter.check("k", 0).allowed, true);
  assert.equal(limiter.check("k", 500).allowed, false);
  assert.equal(limiter.check("k", 1500).allowed, true);
});

test("limiter keeps keys independent", () => {
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000 });
  assert.equal(limiter.check("a", 0).allowed, true);
  assert.equal(limiter.check("b", 0).allowed, true);
  assert.equal(limiter.check("a", 0).allowed, false);
});

test("limiter does not grow without bound under spoofed keys", () => {
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 10 });
  for (let i = 0; i < 500; i++) limiter.check("ip-" + i, 0);
  assert.ok(limiter.size() <= 10, `expected <= 10 keys, got ${limiter.size()}`);
});

test("clientId uses the first forwarded hop only", () => {
  // Later hops are caller-controlled, so they must not become the bucket key.
  assert.equal(clientId({ "x-forwarded-for": "1.2.3.4, 9.9.9.9" }), "1.2.3.4");
  assert.equal(clientId({ "x-real-ip": "5.6.7.8" }), "5.6.7.8");
  assert.equal(clientId({}), "unknown");
});

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

test("OPTIONS on the OpenAI surface is answerable cross-origin", async () => {
  const res = await handleRequest(host(), "OPTIONS", "/v1/chat/completions", "", {});
  assert.equal(res.status, 204);
  assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
  assert.equal(res.body, "");
});

test("GET /v1/models carries CORS", async () => {
  const res = await handleRequest(host(), "GET", "/v1/models", "", {});
  assert.equal(res.status, 200);
  assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
});

test("/ledger is NOT exposed cross-origin", async () => {
  // Request history is personal data; a wildcard here would let any page read it
  // through a visitor's browser.
  const res = await handleRequest(host(), "GET", "/ledger", "", {});
  assert.equal(res.headers["Access-Control-Allow-Origin"], undefined);
});

test("health is not cross-origin either", async () => {
  const res = await handleRequest(host(), "GET", "/health", "", {});
  assert.equal(res.headers["Access-Control-Allow-Origin"], undefined);
});

// ---------------------------------------------------------------------------
// Body cap
// ---------------------------------------------------------------------------

test("oversized bodies are rejected before any work happens", async () => {
  const huge = post({ prompt: "x".repeat(70_000) });
  const res = await handleRequest(host(), "POST", "/agent", huge, {
    "x-forwarded-for": "10.1.0.1",
  });
  assert.equal(res.status, 413);
  assert.match(res.body, /payload_too_large/);
});

test("a normal body is accepted", async () => {
  const res = await handleRequest(host(), "POST", "/agent", post({ prompt: "hi" }), {
    "x-forwarded-for": "10.1.0.2",
  });
  assert.notEqual(res.status, 413);
});

// ---------------------------------------------------------------------------
// Rate limiting through the router
// ---------------------------------------------------------------------------

test("the chat route returns 429 with Retry-After after 30 requests", async () => {
  const ip = { "x-forwarded-for": "10.2.0.1" };
  let last = await handleRequest(host(), "POST", "/agent", post({ prompt: "hi" }), ip);
  for (let i = 0; i < 30; i++) {
    last = await handleRequest(host(), "POST", "/agent", post({ prompt: "hi" }), ip);
  }
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers["Retry-After"]) >= 1);
  assert.match(last.body, /rate_limited/);
});

test("a different client is unaffected by a throttled one", async () => {
  const res = await handleRequest(host(), "POST", "/agent", post({ prompt: "hi" }), {
    "x-forwarded-for": "10.2.0.2",
  });
  assert.equal(res.status, 200);
});

test("GET routes are never rate limited", async () => {
  const ip = { "x-forwarded-for": "10.2.0.3" };
  for (let i = 0; i < 50; i++) {
    const res = await handleRequest(host(), "GET", "/v1/models", "", ip);
    assert.equal(res.status, 200);
  }
});

// ---------------------------------------------------------------------------
// Provider timeout
// ---------------------------------------------------------------------------

test("providers get a bounded timeout", () => {
  assert.ok(PROVIDER_TIMEOUT_MS > 0);
  assert.ok(PROVIDER_TIMEOUT_MS <= 60_000, "a timeout longer than a minute is not a timeout");
});

test("every provider call is bounded by an AbortSignal", async () => {
  // Asserted on the providers directly: the agent can answer from a tool plan
  // without ever reaching the network, so routing it through /agent would test
  // the wrong thing.
  const seen: boolean[] = [];
  const ctx = {
    fetch: async (_url: string, init: any) => {
      seen.push(Boolean(init?.signal));
      throw new Error("offline");
    },
    secret: () => "test-key",
  };

  for (const provider of PROVIDERS) {
    await provider.call("hi", ctx as any);
  }

  assert.equal(seen.length, PROVIDERS.length, "every provider should have attempted a call");
  assert.ok(seen.every(Boolean), "a provider call went out without an AbortSignal");
});

test("the agent route still answers when every provider is offline", async () => {
  const res = await handleRequest(
    host(),
    "POST",
    "/agent",
    post({ prompt: "hi" }),
    { "x-forwarded-for": "10.3.0.1" }
  );
  assert.equal(res.status, 200);
  assert.ok(res.body.length > 0);
});
