// zceaai — one route table, shared by every host. Adapters marshal their native
// Request/Response into this plain shape, so the Node floor and the Workers edge
// cannot drift on what a request does.

import { runAgentic, createToolExecutor, authorizeTools, AGENT_TOOLS } from "../core/agent.ts";
import { createCooldownStore } from "../core/cooldown.ts";
import { clientId, createRateLimiter } from "../core/ratelimit.ts";
import { MemoryLedger, consoleSink } from "../core/ledger.ts";
import { PROVIDERS, secretReaderFrom } from "../core/providers.ts";
import { handleTelegramUpdate, parseTelegramUpdate } from "../telegram.ts";
import type { AgentTool, LedgerEntry } from "../core/types.ts";

export interface HostEnv {
  env: Record<string, unknown>;
  fetch: (
    url: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      // AbortSignal, used to bound a slow provider. `any` because the two hosts
      // expose different (compatible) fetch typings and this is the seam.
      signal?: any;
    }
  ) => Promise<any>;
  now: () => number;
}

export interface PlainResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const json = (status: number, value: unknown): PlainResponse => ({
  status,
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify(value),
});

const jsonWith = (status: number, value: unknown, extra: Record<string, string>): PlainResponse => ({
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
  body: JSON.stringify(value),
});

const ledger = new MemoryLedger(consoleSink);

// Module scope on purpose: on Workers this survives between requests inside the
// same isolate, which is exactly the window where a cooldown is useful.
const cooldown = createCooldownStore();

// A public free-LLM proxy needs a brake. See core/ratelimit.ts for why this is
// per-isolate memory rather than a global quota.
const chatLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
const telegramLimiter = createRateLimiter({ limit: 120, windowMs: 60_000 });

/** Refuse anything larger than this. A chat request is never 64 KB. */
const MAX_BODY_BYTES = 64 * 1024;

/** Length-safe constant-time-ish comparison without a runtime-specific crypto import. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseTools(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}

interface ChatMessage {
  role?: unknown;
  content?: unknown;
}

/** Flatten an OpenAI-style message list into one prompt, keeping turn structure. */
export function messagesToPrompt(messages: ChatMessage[]): string {
  const turns: string[] = [];
  for (const message of messages) {
    const content = typeof message?.content === "string" ? message.content.trim() : "";
    if (!content) continue;
    const role = typeof message?.role === "string" ? message.role : "user";
    turns.push(role === "user" ? content : `${role}: ${content}`);
  }
  return turns.join("\n\n");
}

function sseChunk(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

async function route(
  host: HostEnv,
  method: string,
  url: URL,
  rawBody: string,
  headers: Record<string, string>
): Promise<PlainResponse> {
  if (method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
    return json(200, {
      ok: true,
      service: "zceaai",
      rateLimit: { chat: 30, telegram: 120, windowSeconds: 60 },
      providers: PROVIDERS.map((p) => ({
        id: p.id,
        name: p.name,
        keyless: !p.requires,
        // Visible so an operator can tell a dead bird from a missing key.
        cooldownUntil: cooldown.until(p.id),
      })),
    });
  }

  if (method === "GET" && url.pathname === "/ledger") {
    // Request history is personal data. Fail closed: without a token the endpoint
    // is closed, rather than open by default the way it used to be.
    const expected = host.env.LEDGER_TOKEN;
    if (typeof expected !== "string" || !expected) {
      return json(403, { error: "ledger_locked", hint: "set LEDGER_TOKEN to enable /ledger" });
    }
    const supplied = headers["authorization"] ?? "";
    const token = supplied.startsWith("Bearer ") ? supplied.slice(7) : supplied;
    if (!safeEqual(token, expected)) return json(401, { error: "unauthorized" });
    return json(200, { entries: ledger.all() as LedgerEntry[], capacity: ledger.size() });
  }

  // ---- OpenAI-compatible surface -------------------------------------------
  // The README promises "point any OpenAI-compatible client at it". Without these
  // two routes that promise was false: only /agent existed, which no client speaks.

  if (method === "GET" && url.pathname === "/v1/models") {
    return json(200, {
      object: "list",
      data: [
        { id: "zceaai-flock", object: "model", owned_by: "zceaai" },
        ...PROVIDERS.map((p) => ({ id: p.id, object: "model", owned_by: "zceaai" })),
      ],
    });
  }

  if (method === "POST" && url.pathname === "/v1/chat/completions") {
    let parsed: { messages?: unknown; stream?: unknown; model?: unknown; tools?: unknown };
    try {
      parsed = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return json(400, { error: { message: "invalid_json", type: "invalid_request_error" } });
    }
    const messages = Array.isArray(parsed.messages) ? (parsed.messages as ChatMessage[]) : [];
    const prompt = messagesToPrompt(messages);
    if (!prompt) {
      return json(400, {
        error: { message: "messages_required", type: "invalid_request_error" },
      });
    }

    const requestedModel = typeof parsed.model === "string" ? parsed.model : "zceaai-flock";
    const result = await runAgentic(prompt, {
      providers: PROVIDERS,
      ctx: { fetch: host.fetch, secret: secretReaderFrom(host.env) },
      cooldownUntil: (id) => cooldown.until(id),
      record: (id, ok, error) => cooldown.record(id, ok, error, host.now()),
      now: host.now(),
      ledger,
      userId: "openai",
      // Server-side allow-list: a client cannot expand what the agent may do.
      tools: AGENT_TOOLS as readonly AgentTool[],
      executeTool: createToolExecutor({ fetch: host.fetch, now: host.now }),
    });

    const content = result.answer || "No provider answered right now.";
    const id = "chatcmpl-" + result.refId;
    const created = Math.floor(host.now() / 1000);

    if (parsed.stream === true) {
      const chunk = {
        id,
        object: "chat.completion.chunk",
        created,
        model: requestedModel,
        choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
      };
      const done = {
        id,
        object: "chat.completion.chunk",
        created,
        model: requestedModel,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      };
      return {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
        body: sseChunk(chunk) + sseChunk(done) + "data: [DONE]\n\n",
      };
    }

    return json(200, {
      id,
      object: "chat.completion",
      created,
      model: requestedModel,
      choices: [
        { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
      ],
      // Honest accounting: we do not know the provider's token counts.
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      x_zceaai: { answeredBy: result.answeredBy, attempts: result.attempts.length },
    });
  }

  // ---- Native agent surface -------------------------------------------------

  if (method === "POST" && url.pathname === "/agent") {
    let parsed: { prompt?: unknown; tools?: unknown; userId?: unknown };
    try {
      parsed = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return json(400, { error: "invalid_json" });
    }
    const prompt = typeof parsed.prompt === "string" ? parsed.prompt.trim() : "";
    if (!prompt) return json(400, { error: "prompt_required" });

    const secret = secretReaderFrom(host.env);
    const authorized = authorizeTools(parseTools(parsed.tools), AGENT_TOOLS as readonly AgentTool[]);
    const executeTool = createToolExecutor({ fetch: host.fetch, now: host.now });

    const result = await runAgentic(prompt, {
      providers: PROVIDERS,
      ctx: { fetch: host.fetch, secret },
      cooldownUntil: (id) => cooldown.until(id),
      record: (id, ok, error) => cooldown.record(id, ok, error, host.now()),
      now: host.now(),
      ledger,
      userId: typeof parsed.userId === "string" ? parsed.userId : "anonymous",
      tools: authorized.tools,
      executeTool,
    });

    return json(200, result);
  }

  if (method === "POST" && url.pathname === "/telegram/webhook") {
    const token = host.env.TELEGRAM_BOT_TOKEN;
    if (typeof token !== "string" || !token) return json(503, { error: "telegram_not_configured" });

    // Telegram signs every webhook call with the secret given to setWebhook.
    // Without this check anyone who learns the URL can burn the provider quota
    // and send messages as the bot.
    const expectedSecret = host.env.TELEGRAM_WEBHOOK_SECRET;
    if (typeof expectedSecret === "string" && expectedSecret) {
      const supplied = headers["x-telegram-bot-api-secret-token"] ?? "";
      if (!safeEqual(supplied, expectedSecret)) return json(401, { error: "bad_webhook_secret" });
    }

    const update = parseTelegramUpdate(rawBody);
    if (!update) return json(400, { error: "invalid_update" });
    await handleTelegramUpdate(host, token, update);
    return json(200, { ok: true });
  }

  return json(404, { error: "not_found", path: url.pathname });
}

// ---- Edge policy: CORS, size cap, rate limit -------------------------------

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "600",
};

/**
 * Only the public OpenAI-compatible surface is cross-origin.
 *
 * `/ledger` must stay same-origin: with `*` on it, any page on the internet could
 * read request history through a visitor's browser.
 */
function corsFor(pathname: string): Record<string, string> {
  return pathname.startsWith("/v1/") ? CORS_HEADERS : {};
}

function withHeaders(response: PlainResponse, extra: Record<string, string>): PlainResponse {
  if (Object.keys(extra).length === 0) return response;
  return { ...response, headers: { ...extra, ...response.headers } };
}

function limitFor(
  method: string,
  pathname: string,
  headers: Record<string, string>,
  now: number
): PlainResponse | null {
  if (method !== "POST") return null;
  const isTelegram = pathname === "/telegram/webhook";
  const isAgent = pathname === "/v1/chat/completions" || pathname === "/agent";
  if (!isTelegram && !isAgent) return null;

  const limiter = isTelegram ? telegramLimiter : chatLimiter;
  const decision = limiter.check(clientId(headers), now);
  if (decision.allowed) return null;

  return {
    status: 429,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Retry-After": String(decision.retryAfter),
    },
    body: JSON.stringify({
      error: {
        message: "rate_limited",
        type: "rate_limit_error",
        retry_after: decision.retryAfter,
      },
    }),
  };
}

export async function handleRequest(
  host: HostEnv,
  method: string,
  path: string,
  rawBody: string,
  headers: Record<string, string> = {}
): Promise<PlainResponse> {
  const url = new URL(path, "http://zceaai.local");
  const cors = corsFor(url.pathname);

  if (method === "OPTIONS") {
    return { status: 204, headers: cors, body: "" };
  }

  if (rawBody.length > MAX_BODY_BYTES) {
    return withHeaders(
      json(413, {
        error: { message: "payload_too_large", type: "invalid_request_error", limit: MAX_BODY_BYTES },
      }),
      cors
    );
  }

  const limited = limitFor(method, url.pathname, headers, host.now());
  if (limited) return withHeaders(limited, cors);

  return withHeaders(await route(host, method, url, rawBody, headers), cors);
}
