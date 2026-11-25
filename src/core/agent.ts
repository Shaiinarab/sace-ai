// zceaai — the agent loop. Run allow-listed tools, fold their results into the
// prompt, then fly the flock. Pure: fetch and the clock arrive as arguments.

import { flyFlock } from "./flock.ts";
import type { FlockDeps } from "./flock.ts";
import { AGENT_TOOLS, SEARCH_ENDPOINT } from "./providers.ts";
import type {
  AgentResult,
  AgentTool,
  LedgerPort,
  ToolInvocation,
} from "./types.ts";

export const MAX_TOOL_ITERATIONS = 4;

export function createToolExecutor(deps: {
  fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  now: () => number;
}): (inv: ToolInvocation) => Promise<string> {
  return async (inv) => {
    switch (inv.tool) {
      case "get_server_time":
        return new Date(deps.now()).toISOString();
      case "search_web": {
        const query = String(inv.args.query ?? "").trim();
        if (!query) return "No search query supplied.";
        const url = SEARCH_ENDPOINT + "?q=" + encodeURIComponent(query) + "&format=json&no_html=1";
        const res = await deps.fetch(url);
        if (!res.ok) throw new Error("search_http_" + res.status);
        const data = (await res.json()) as { AbstractText?: string };
        return data.AbstractText || "No instant answer.";
      }
      default:
        throw new Error("no executor for tool: " + String(inv.tool));
    }
  };
}

function buildSynthesisPrompt(prompt: string, observations: string[]): string {
  if (observations.length === 0) return prompt;
  const context = observations.map((o, i) => `[tool ${i + 1}] ${o}`).join("\n");
  return `${prompt}\n\nTool results:\n${context}`;
}

export async function runAgent(
  prompt: string,
  tools: readonly AgentTool[],
  execute: (inv: ToolInvocation) => Promise<string>
): Promise<{ effectivePrompt: string; toolIterations: number }> {
  const requested = [...tools];
  const observations: string[] = [];
  const iterations = Math.min(requested.length, MAX_TOOL_ITERATIONS);
  for (let i = 0; i < iterations; i++) {
    const tool = requested[i];
    const observation = await execute({ tool: tool.name, args: {} });
    observations.push(observation);
  }
  return {
    effectivePrompt: buildSynthesisPrompt(prompt, observations),
    toolIterations: observations.length > 0 ? iterations : 0,
  };
}

export interface AgentDeps extends FlockDeps {
  ledger?: LedgerPort;
  userId?: string;
  tools?: readonly AgentTool[];
  executeTool: (inv: ToolInvocation) => Promise<string>;
}

export async function runAgentic(
  prompt: string,
  deps: AgentDeps
): Promise<AgentResult> {
  const refId = "ref_" + (deps.now?.() ?? Date.now()) + "_" + Math.random().toString(36).slice(2, 8);
  const tools = deps.tools ?? [];
  const agent = await runAgent(prompt, tools, deps.executeTool);

  await deps.ledger?.log({
    userId: deps.userId ?? "anonymous",
    refId,
    timestamp: deps.now?.() ?? Date.now(),
    action: "execute",
    details: JSON.stringify({ tools: tools.map((t) => t.name) }),
  });

  const result = await flyFlock(agent.effectivePrompt, deps);

  return {
    answer: result.answer,
    answeredBy: result.answeredBy,
    attempts: result.attempts,
    toolIterations: agent.toolIterations,
    refId,
  };
}

export function authorizeTools(requested: string[], available: readonly AgentTool[]) {
  const names = new Set(available.map((t) => t.name));
  const allowed = requested.filter((n) => names.has(n));
  const blocked = requested.filter((n) => !names.has(n));
  return { tools: available.filter((t) => allowed.includes(t.name)), blockedTools: blocked };
}

export { AGENT_TOOLS };