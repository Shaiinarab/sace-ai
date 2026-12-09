// zceaai — the provider catalog. One keyless bird guarantees the zero-KYC floor;
// the rest are free-tier OpenAI-compatible endpoints activated by an optional key.

import type {
  Provider,
  ProviderContext,
  ProviderCallResult,
  RequestInitLike,
  SecretReader,
} from "./types.ts";

export const AGENT_TOOLS = [
  {
    name: "get_server_time",
    description: "Return the current server time as an ISO 8601 string.",
    parameters: {},
  },
  {
    name: "search_web",
    description: "Search the public web via DuckDuckGo and return the top snippet.",
    parameters: {
      query: { type: "string", description: "The search query." },
    },
  },
] as const;

export const SEARCH_ENDPOINT = "https://api.duckduckgo.com/";

/**
 * How long a single provider may take before we move to the next bird.
 *
 * Without this the fallback chain is a lie: one provider that accepts the
 * connection and never answers holds the whole request open until the platform
 * kills it, so the other five never get a turn.
 */
export const PROVIDER_TIMEOUT_MS = 20_000;

/** Attach an abort signal when the runtime supports it; degrade quietly if not. */
function withTimeout(init: RequestInitLike): RequestInitLike {
  try {
    const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => unknown }).timeout;
    if (typeof timeout === "function") {
      return { ...init, signal: timeout.call(AbortSignal, PROVIDER_TIMEOUT_MS) };
    }
  } catch {
    // Older runtime: no timeout, same as before.
  }
  return init;
}

function openAiCompatible(spec: {
  id: string;
  name: string;
  model: string;
  priority: number;
  baseUrl: string;
  requires?: string;
  keyless?: boolean;
}): Provider {
  return {
    id: spec.id,
    name: spec.name,
    model: spec.model,
    priority: spec.priority,
    ...(spec.requires ? { requires: spec.requires } : {}),
    async call(prompt: string, ctx: ProviderContext): Promise<ProviderCallResult> {
      const key = spec.requires ? ctx.secret(spec.requires) : undefined;
      if (spec.requires && !key) return { ok: false, error: "dormant" };
      try {
        const res = await ctx.fetch(
          spec.baseUrl + "/chat/completions",
          withTimeout({
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(key ? { Authorization: "Bearer " + key } : {}),
            },
            body: JSON.stringify({
              model: spec.model,
              messages: [{ role: "user", content: prompt }],
            }),
          })
        );
        if (!res.ok) return { ok: false, error: "http_" + res.status };
        const data = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const answer = data.choices?.[0]?.message?.content;
        if (!answer) return { ok: false, error: "empty" };
        return { ok: true, answer };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  };
}

// The keyless floor. Pollinations serves free, no-key completions; it is the bird
// that makes a zero-secret deployment answer at all.
const pollinations: Provider = {
  id: "pollinations",
  name: "Pollinations (keyless)",
  model: "openai",
  priority: 10,
  async call(prompt: string, ctx: ProviderContext): Promise<ProviderCallResult> {
    try {
      const res = await ctx.fetch(
        "https://text.pollinations.ai/openai",
        withTimeout({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "openai",
            messages: [{ role: "user", content: prompt }],
          }),
        })
      );
      if (!res.ok) return { ok: false, error: "http_" + res.status };
      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const answer = data.choices?.[0]?.message?.content;
      if (!answer) return { ok: false, error: "empty" };
      return { ok: true, answer };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  },
};

export const PROVIDERS: readonly Provider[] = [
  pollinations,
  openAiCompatible({
    id: "groq",
    name: "Groq",
    model: "llama-3.3-70b-versatile",
    priority: 20,
    baseUrl: "https://api.groq.com/openai/v1",
    requires: "GROQ_API_KEY",
  }),
  openAiCompatible({
    id: "gemini",
    name: "Gemini",
    model: "gemini-2.0-flash",
    priority: 30,
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    requires: "GEMINI_API_KEY",
  }),
  openAiCompatible({
    id: "openrouter",
    name: "OpenRouter (free router)",
    model: "openrouter/free",
    priority: 40,
    baseUrl: "https://openrouter.ai/api/v1",
    requires: "OPENROUTER_API_KEY",
  }),
  openAiCompatible({
    id: "cerebras",
    name: "Cerebras",
    model: "llama-3.3-70b",
    priority: 50,
    baseUrl: "https://api.cerebras.ai/v1",
    requires: "CEREBRAS_API_KEY",
  }),
  openAiCompatible({
    id: "nvidia",
    name: "NVIDIA NIM",
    model: "meta/llama-3.3-70b-instruct",
    priority: 60,
    baseUrl: "https://integrate.api.nvidia.com/v1",
    requires: "NVIDIA_API_KEY",
  }),
];

export function resolveSecret(env: Record<string, unknown>, name: string): string | undefined {
  const v = env[name];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export function secretReaderFrom(env: Record<string, unknown>): SecretReader {
  return (name) => resolveSecret(env, name);
}