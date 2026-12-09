// zceaai — Telegram bridge. One webhook turns a chat message into an agent run and
// replies. Shared by both hosts; the bot token is the only secret it needs.

import { runAgentic, createToolExecutor, AGENT_TOOLS } from "./core/agent.ts";
import { createCooldownStore } from "./core/cooldown.ts";
import { PROVIDERS, secretReaderFrom } from "./core/providers.ts";
import type { HostEnv } from "./shared/app.ts";
import type { AgentTool } from "./core/types.ts";

/** Telegram rejects messages longer than 4096 characters. */
const TELEGRAM_MAX_CHARS = 4000;

const cooldown = createCooldownStore();

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    chat: { id: number };
    from?: { id: number };
    text?: string;
  };
}

export function parseTelegramUpdate(raw: string): TelegramUpdate | null {
  if (raw.length > 64_000) return null;
  try {
    const parsed = JSON.parse(raw) as TelegramUpdate;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.message?.chat?.id !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Split a long answer on paragraph or word boundaries so Telegram accepts it. */
export function splitForTelegram(text: string, limit = TELEGRAM_MAX_CHARS): string[] {
  if (text.length <= limit) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf(" "));
    const end = cut > limit / 2 ? cut : limit;
    parts.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) parts.push(rest);
  return parts.slice(0, 4);
}

/**
 * Send via the host's fetch, not the global one.
 *
 * The previous version used the global `fetch`, which made the bridge
 * untestable (the whole point of HostEnv is that every capability arrives as an
 * argument) and bypassed whatever the host does for retries or egress rules.
 */
async function telegramApi(
  host: HostEnv,
  token: string,
  method: string,
  payload: Record<string, unknown>
): Promise<void> {
  await host.fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function handleTelegramUpdate(
  host: HostEnv,
  token: string,
  update: TelegramUpdate
): Promise<string | null> {
  const text = update.message?.text?.trim();
  const chatId = update.message?.chat.id;
  if (!text || chatId === undefined) return null;

  const secret = secretReaderFrom(host.env);
  const executeTool = createToolExecutor({ fetch: host.fetch, now: host.now });
  const result = await runAgentic(text, {
    providers: PROVIDERS,
    ctx: { fetch: host.fetch, secret },
    cooldownUntil: (id) => cooldown.until(id),
    record: (id, ok, error) => cooldown.record(id, ok, error, host.now()),
    now: host.now(),
    userId: "telegram:" + chatId,
    tools: AGENT_TOOLS as readonly AgentTool[],
    executeTool,
  });

  const reply = result.answer || "No provider answered right now.";
  for (const part of splitForTelegram(reply)) {
    await telegramApi(host, token, "sendMessage", { chat_id: chatId, text: part });
  }
  return reply;
}
