import { test } from "node:test";
import assert from "node:assert/strict";
import { flyFlock } from "../src/core/flock.ts";
import { authorizeTools, runAgentic, createToolExecutor } from "../src/core/agent.ts";
import { AGENT_TOOLS } from "../src/core/providers.ts";
import { handleRequest } from "../src/shared/app.ts";
import type { Provider, ProviderContext } from "../src/core/types.ts";

const okProvider = (id: string, answer: string, priority = 10): Provider => ({
  id,
  name: id,
  model: "test",
  priority,
  async call() {
    return { ok: true, answer };
  },
});

const deadProvider = (id: string, priority = 10): Provider => ({
  id,
  name: id,
  model: "test",
  priority,
  async call() {
    return { ok: false, error: "down" };
  },
});

const ctx: ProviderContext = {
  fetch: async () => new Response("{}", { status: 200 }),
  secret: () => undefined,
};

test("flock: first healthy bird answers", async () => {
  const r = await flyFlock("hi", { providers: [okProvider("a", "A")], ctx });
  assert.equal(r.answeredBy, "a");
  assert.equal(r.answer, "A");
});

test("flock: fails over past a dead bird", async () => {
  const r = await flyFlock("hi", {
    providers: [deadProvider("a", 10), okProvider("b", "B", 20)],
    ctx,
  });
  assert.equal(r.answeredBy, "b");
  assert.deepEqual(r.attempts.map((a) => a.reason), ["failed", "answered"]);
});

test("flock: all dead -> answeredBy none, honest empty answer", async () => {
  const r = await flyFlock("hi", { providers: [deadProvider("a")], ctx });
  assert.equal(r.answeredBy, "none");
  assert.equal(r.answer, "");
});

test("flock: a keyed bird with no secret is skipped dormant", async () => {
  const keyed: Provider = {
    id: "k",
    name: "k",
    model: "m",
    priority: 5,
    requires: "K",
    async call() {
      return { ok: true, answer: "should not run" };
    },
  };
  const r = await flyFlock("hi", { providers: [keyed, okProvider("a", "A")], ctx });
  assert.equal(r.answeredBy, "a");
  assert.equal(r.attempts[0].reason, "skipped_dormant");
});

test("authorizeTools blocks unknown names and keeps known", () => {
  const a = authorizeTools(["get_server_time", "nope"], AGENT_TOOLS as any);
  assert.deepEqual(a.blockedTools, ["nope"]);
  assert.deepEqual(a.tools.map((t) => t.name), ["get_server_time"]);
});

test("runAgentic: writes the ledger before flying and returns the answer", async () => {
  const entries: unknown[] = [];
  const r = await runAgentic("hello", {
    providers: [okProvider("a", "hi there")],
    ctx,
    cooldownUntil: () => 0,
    record: () => {},
    now: () => 123,
    ledger: { log: (e) => void entries.push(e) },
    tools: [],
    executeTool: async () => "",
  });
  assert.equal(r.answer, "hi there");
  assert.equal(r.answeredBy, "a");
  assert.equal(entries.length, 1);
});

test("app: GET /health lists the keyless floor", async () => {
  const res = await handleRequest(
    { env: {}, fetch: async () => new Response("{}"), now: () => 0 },
    "GET",
    "/health",
    ""
  );
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.ok(body.providers.some((p: any) => p.keyless));
});

test("app: POST /agent without prompt is 400", async () => {
  const res = await handleRequest(
    { env: {}, fetch: async () => new Response("{}"), now: () => 0 },
    "POST",
    "/agent",
    JSON.stringify({})
  );
  assert.equal(res.status, 400);
});

test("app: POST /agent runs the flock and answers", async () => {
  const res = await handleRequest(
    {
      env: {},
      fetch: async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
          status: 200,
        }),
      now: () => 0,
    },
    "POST",
    "/agent",
    JSON.stringify({ prompt: "hi" })
  );
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).answer, "ok");
});

test("tool executor: get_server_time returns an ISO string", async () => {
  const exec = createToolExecutor({ fetch: async () => new Response("{}"), now: () => 0 });
  const out = await exec({ tool: "get_server_time", args: {} });
  assert.match(out, /^\d{4}-\d{2}-\d{2}T/);
});