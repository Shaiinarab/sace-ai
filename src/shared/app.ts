// zceaai — one route table, shared by every host. Adapters marshal their native
// Request/Response into this plain shape, so the Node floor and the Workers edge
// cannot drift on what a request does.

import { runAgentic, createToolExecutor, authorizeTools, AGENT_TOOLS } from "../core/agent.ts";
import { MemoryLedger, consoleSink } from "../core/ledger.ts";
import { PROVIDERS, secretReaderFrom } from "../core/providers.ts";
import { handleTelegramUpdate, parseTelegramUpdate } from "../telegram.ts";
import type { AgentTool, LedgerEntry } from "../core/types.ts";

export interface HostEnv {
  env: Record<string, unknown>;
  fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<any>;
  now: () => number;
}

export interface PlainResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const json = (status: number, value: unknown): PlainResponse => ({
  status,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});

const ledger = new MemoryLedger(consoleSink);

function parseTools(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}

export async function handleRequest(
  host: HostEnv,
  method: string,
  path: string,
  rawBody: string
): Promise<PlainResponse> {
  const url = new URL(path, "http://zceaai.local");

  if (method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
    return json(200, {
      ok: true,
      service: "zceaai",
      providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, keyless: !p.requires })),
    });
  }

  if (method === "GET" && url.pathname === "/ledger") {
    return json(200, { entries: ledger.all() as LedgerEntry[] });
  }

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
      cooldownUntil: () => 0,
      record: () => {},
      now: host.now,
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
    const update = parseTelegramUpdate(rawBody);
    if (!update) return json(400, { error: "invalid_update" });
    await handleTelegramUpdate(host, token, update);
    return json(200, { ok: true });
  }

  return json(404, { error: "not_found", path: url.pathname });
}