// zceaai — Telegram bridge. One webhook turns a chat message into an agent run and
// replies. Shared by both hosts; the bot token is the only secret it needs.

import { runAgentic, createToolExecutor, AGENT_TOOLS } from "./core/agent.ts";
import { PROVIDERS, secretReaderFrom } from "./core/providers.ts";
import type { HostEnv } from "./shared/app.ts";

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

async function telegramApi(token: string, method: string, payload: Record<string, unknown>): Promise<void> {
  await fetch("https://api.telegram.org/bot" + token + "/" + method, {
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
    cooldownUntil: () => 0,
    record: () => {},
    now: host.now,
    userId: "telegram:" + chatId,
    tools: AGENT_TOOLS as readonly import("./core/types.ts").AgentTool[],
    executeTool,
  });

  const reply = result.answer || "No provider answered right now.";
  await telegramApi(token, "sendMessage", { chat_id: chatId, text: reply });
  return reply;
}