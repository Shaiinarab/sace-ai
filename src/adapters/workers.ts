// zceaai — the Cloudflare Workers host. Free to deploy (workers free tier), no card
// required for the keyless floor. The AI binding is optional; the flock degrades to
// whatever is configured, exactly like the Node host.

import { handleRequest } from "../shared/app.ts";

/** `Headers` is not iterable under this tsconfig's DOM lib, so copy it explicitly. */
function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export interface Env {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  CEREBRAS_API_KEY?: string;
  NVIDIA_API_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const body = request.method === "POST" ? await request.text() : "";
    const out = await handleRequest(
      {
        env: env as unknown as Record<string, unknown>,
        fetch: (u, init) => fetch(u, init),
        now: () => Date.now(),
      },
      request.method,
      url.pathname + url.search,
      body,
      headersToRecord(request.headers)
    );
    return new Response(out.body, { status: out.status, headers: out.headers });
  },
};