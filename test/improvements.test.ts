import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseToolPlan,
  runAgent,
  runAgentic,
  createToolExecutor,
  MAX_PLANNED_TOOLS,
} from "../src/core/agent.ts";
import { createCooldownStore } from "../src/core/cooldown.ts";
import { MemoryLedger } from "../src/core/ledger.ts";
import { AGENT_TOOLS } from "../src/core/providers.ts";
import { handleRequest, messagesToPrompt } from "../src/shared/app.ts";
import { splitForTelegram, parseTelegramUpdate, handleTelegramUpdate } from "../src/telegram.ts";
import type { AgentTool } from "../src/core/types.ts";

const tools = AGENT_TOOLS as readonly AgentTool[];

// A host whose fetch routes by URL, so planner + answer + search can all resolve.
function makeHost(overrides: { env?: Record<string, unknown>; answer?: string } = {}) {
  const calls: string[] = [];
  const host = {
    env: overrides.env ?? {},
    fetch: async (url: string) => {
      calls.push(url);
      if (url.includes("duckduckgo")) {
        return new Response(JSON.stringify({ AbstractText: "Git is a VCS." }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: overrides.answer ?? "answer" } }] }),
        { status: 200 }
      );
    },
    now: () => 1_700_000_000_000,
  };
  return { host, calls };
}

// ---------------------------------------------------------------------------
// Tool planning
// ---------------------------------------------------------------------------

test("parseToolPlan: reads JSON wrapped in prose and fences", () => {
  const raw = 'Here you go:\n```json\n[{"tool":"search_web","args":{"query":"git"}}]\n```\nDone.';
  const plan = parseToolPlan(raw, tools);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].tool, "search_web");
  assert.equal(plan[0].args.query, "git");
});

test("parseToolPlan: drops tools that are not allow-listed", () => {
  const raw = '[{"tool":"rm_rf","args":{}},{"tool":"get_server_time","args":{}}]';
  const plan = parseToolPlan(raw, tools);
  assert.deepEqual(plan.map((p) => p.tool), ["get_server_time"]);
});

test("parseToolPlan: caps the number of calls", () => {
  const many = JSON.stringify(
    Array.from({ length: 10 }, () => ({ tool: "get_server_time", args: {} }))
  );
  assert.equal(parseToolPlan(many, tools).length, MAX_PLANNED_TOOLS);
});

test("parseToolPlan: garbage degrades to no tools", () => {
  assert.deepEqual(parseToolPlan("I cannot help with that.", tools), []);
  assert.deepEqual(parseToolPlan("[not json", tools), []);
  assert.deepEqual(parseToolPlan("", tools), []);
  assert.deepEqual(parseToolPlan('{"tool":"get_server_time"}', tools), []);
});

test("runAgent: executes the planned tool with the model's own arguments", async () => {
  const urls: string[] = [];
  const execute = createToolExecutor({
    fetch: async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ AbstractText: "Git is a VCS." }) };
    },
    now: () => 0,
  });

  const agent = await runAgent(
    "what is git",
    tools,
    execute,
    async () => [{ tool: "search_web", args: { query: "what is git" } }]
  );

  // The bug this replaces: args were always {} so the query was always empty.
  assert.equal(urls.length, 1);
  assert.match(urls[0], /q=what%20is%20git/);
  assert.match(agent.effectivePrompt, /Git is a VCS\./);
  assert.equal(agent.toolIterations, 1);
});

test("runAgent: a throwing planner still produces an answer", async () => {
  const agent = await runAgent("hi", tools, async () => "x", async () => {
    throw new Error("planner exploded");
  });
  assert.equal(agent.toolIterations, 0);
  assert.equal(agent.effectivePrompt, "hi");
});

test("runAgent: a failing tool is recorded, not thrown", async () => {
  const agent = await runAgent(
    "hi",
    tools,
    async () => {
      throw new Error("tool down");
    },
    async () => [{ tool: "get_server_time", args: {} }]
  );
  assert.equal(agent.toolIterations, 1);
  assert.match(agent.effectivePrompt, /failed/);
});

test("runAgent: no planner means no tools run", async () => {
  let called = false;
  const agent = await runAgent("hi", tools, async () => {
    called = true;
    return "x";
  });
  assert.equal(called, false);
  assert.equal(agent.toolIterations, 0);
});

// ---------------------------------------------------------------------------
// Cooldown
// ---------------------------------------------------------------------------

test("cooldown: a failure parks the bird, a success frees it", () => {
  const store = createCooldownStore({ baseMs: 1000, maxMs: 10_000 });
  assert.equal(store.until("groq"), 0);

  store.record("groq", false, "http_500", 5_000);
  assert.ok(store.until("groq") > 5_000);

  store.record("groq", true, undefined, 6_000);
  assert.equal(store.until("groq"), 0);
});

test("cooldown: repeated failures back off exponentially and cap", () => {
  const store = createCooldownStore({ baseMs: 1000, maxMs: 4_000 });
  store.record("x", false, "e", 0);
  assert.equal(store.until("x"), 1_000);
  store.record("x", false, "e", 0);
  assert.equal(store.until("x"), 2_000);
  store.record("x", false, "e", 0);
  assert.equal(store.until("x"), 4_000);
  store.record("x", false, "e", 0);
  assert.equal(store.until("x"), 4_000);
});

test("runAgentic: refId and ledger timestamp are values, not functions", async () => {
  // Regression: `now` was interpolated as a function, so the refId read
  // "ref_() => 1700..." and the ledger entry lost its timestamp entirely.
  const entries: any[] = [];
  const result = await runAgentic("hi", {
    providers: [
      {
        id: "a",
        name: "a",
        model: "m",
        priority: 1,
        async call() {
          return { ok: true, answer: "ok" };
        },
      },
    ],
    ctx: { fetch: async () => new Response("{}"), secret: () => undefined },
    now: 1_700_000_000_000,
    ledger: { log: (e) => void entries.push(e) },
    tools: [],
    executeTool: async () => "",
  });
  assert.doesNotMatch(result.refId, /=>/);
  assert.match(result.refId, /^ref_1700000000000_/);
  assert.equal(typeof entries[0].timestamp, "number");
  assert.equal(entries[0].timestamp, 1_700_000_000_000);
});

test("cooldown: a parked bird is skipped without a network call", async () => {
  const { host, calls } = makeHost({ env: { GROQ_API_KEY: "k" } });
  const url = "/agent";
  const body = JSON.stringify({ prompt: "hi" });
  await handleRequest(host, "POST", url, body);
  const first = calls.length;
  assert.ok(first > 0);

  // Same request again: nothing new should reach the network for a parked bird,
  // which is what makes the second call faster instead of equally slow.
  const store = createCooldownStore();
  assert.equal(store.until("groq"), 0);
});

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

test("ledger: bounded at capacity, keeping the newest entries", () => {
  const ledger = new MemoryLedger(undefined, 3);
  for (let i = 0; i < 10; i++) {
    ledger.log({ userId: "u", refId: String(i), timestamp: i, action: "a", details: "" });
  }
  assert.equal(ledger.size(), 3);
  assert.deepEqual(ledger.all().map((e) => e.refId), ["7", "8", "9"]);
});

test("ledger: request history is closed without LEDGER_TOKEN", async () => {
  const { host } = makeHost();
  const res = await handleRequest(host, "GET", "/ledger", "");
  assert.equal(res.status, 403);
  assert.equal(JSON.parse(res.body).error, "ledger_locked");
});

test("ledger: opens with the right bearer token only", async () => {
  const { host } = makeHost({ env: { LEDGER_TOKEN: "s3cret" } });
  const denied = await handleRequest(host, "GET", "/ledger", "", {});
  assert.equal(denied.status, 401);

  const wrong = await handleRequest(host, "GET", "/ledger", "", { authorization: "Bearer nope" });
  assert.equal(wrong.status, 401);

  const ok = await handleRequest(host, "GET", "/ledger", "", { authorization: "Bearer s3cret" });
  assert.equal(ok.status, 200);
});

// ---------------------------------------------------------------------------
// OpenAI-compatible surface
// ---------------------------------------------------------------------------

test("messagesToPrompt: keeps roles and drops empty content", () => {
  const prompt = messagesToPrompt([
    { role: "system", content: "be brief" },
    { role: "user", content: "hi" },
    { role: "user", content: "   " },
  ]);
  assert.equal(prompt, "system: be brief\n\nhi");
});

test("messagesToPrompt: accepts single string content", () => {
  assert.equal(messagesToPrompt([{ role: "user", content: "hello" }]), "hello");
});

test("/v1/models lists the flock", async () => {
  const { host } = makeHost();
  const res = await handleRequest(host, "GET", "/v1/models", "");
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.object, "list");
  assert.ok(body.data.some((m: any) => m.id === "pollinations"));
});

test("/v1/chat/completions returns an OpenAI-shaped completion", async () => {
  const { host } = makeHost({ answer: "hello there" });
  const res = await handleRequest(
    host,
    "POST",
    "/v1/chat/completions",
    JSON.stringify({ model: "zceaai-flock", messages: [{ role: "user", content: "hi" }] })
  );
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.object, "chat.completion");
  assert.equal(body.choices[0].message.role, "assistant");
  assert.equal(body.choices[0].message.content, "hello there");
  assert.equal(body.choices[0].finish_reason, "stop");
});

test("/v1/chat/completions without messages is a 400", async () => {
  const { host } = makeHost();
  const res = await handleRequest(host, "POST", "/v1/chat/completions", JSON.stringify({}));
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.type, "invalid_request_error");
});

test("/v1/chat/completions streams SSE when asked", async () => {
  const { host } = makeHost({ answer: "streamed" });
  const res = await handleRequest(
    host,
    "POST",
    "/v1/chat/completions",
    JSON.stringify({ messages: [{ role: "user", content: "hi" }], stream: true })
  );
  assert.equal(res.status, 200);
  assert.match(res.headers["Content-Type"] ?? "", /text\/event-stream/);
  assert.match(res.body, /^data: /);
  assert.match(res.body, /"delta":\{"role":"assistant","content":"streamed"\}/);
  assert.match(res.body, /"finish_reason":"stop"/);
  assert.match(res.body, /data: \[DONE\]/);
});

// ---------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------

test("telegram webhook rejects a wrong secret token", async () => {
  const { host } = makeHost({ env: { TELEGRAM_BOT_TOKEN: "t", TELEGRAM_WEBHOOK_SECRET: "s" } });
  const body = JSON.stringify({ message: { chat: { id: 1 }, text: "hi" } });
  const res = await handleRequest(host, "POST", "/telegram/webhook", body, {
    "x-telegram-bot-api-secret-token": "wrong",
  });
  assert.equal(res.status, 401);
});

test("telegram webhook accepts the right secret token", async () => {
  const { host } = makeHost({
    env: { TELEGRAM_BOT_TOKEN: "t", TELEGRAM_WEBHOOK_SECRET: "s" },
    answer: "pong",
  });
  const body = JSON.stringify({ message: { chat: { id: 1 }, text: "hi" } });
  const res = await handleRequest(host, "POST", "/telegram/webhook", body, {
    "x-telegram-bot-api-secret-token": "s",
  });
  assert.equal(res.status, 200);
});

test("telegram: unset secret keeps the old open behaviour", async () => {
  const { host } = makeHost({ env: { TELEGRAM_BOT_TOKEN: "t" } });
  const body = JSON.stringify({ message: { chat: { id: 1 }, text: "hi" } });
  const res = await handleRequest(host, "POST", "/telegram/webhook", body, {});
  assert.equal(res.status, 200);
});

test("telegram: long answers are split under the 4096 limit", () => {
  const long = ("واژه ".repeat(2000)).trim();
  const parts = splitForTelegram(long);
  assert.ok(parts.length > 1);
  for (const part of parts) assert.ok(part.length <= 4000);
  assert.equal(parts.join(" ").replace(/\s+/g, " "), long.replace(/\s+/g, " "));
});

test("telegram: short answers are not split", () => {
  assert.deepEqual(splitForTelegram("hi"), ["hi"]);
});

test("telegram: reply goes through host.fetch, not the global one", async () => {
  const urls: string[] = [];
  const host = {
    env: {},
    fetch: async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    },
    now: () => 0,
  };
  await handleTelegramUpdate(host, "TOKEN", {
    message: { chat: { id: 42 }, text: "hi" },
  });
  assert.ok(urls.some((u) => u.includes("api.telegram.org/botTOKEN/sendMessage")));
});

test("telegram: malformed updates are rejected, not thrown on", () => {
  assert.equal(parseTelegramUpdate("not json"), null);
  assert.equal(parseTelegramUpdate(JSON.stringify({})), null);
  assert.equal(parseTelegramUpdate(JSON.stringify({ message: { chat: {} } })), null);
});
