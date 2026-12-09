// zceaai — the agent loop. Decide which tools to run, run only those, fold the
// results into the prompt, then fly the flock. Pure: fetch and the clock arrive
// as arguments so the same loop runs on Node and Workers.
//
// The previous loop executed *every* allow-listed tool with empty arguments, so
// `search_web` was always called with `query: ""` and always returned "No search
// query supplied." It looked agentic and never searched. The loop below asks a
// model to produce a plan, validates that plan against the allow-list, and only
// then executes it — with the arguments the model chose.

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
/** A tool result longer than this is truncated before it reaches a provider. */
export const MAX_OBSERVATION_CHARS = 1500;
/** How many tool calls one plan may contain. Keeps latency and cost bounded. */
export const MAX_PLANNED_TOOLS = 2;

export type ToolPlanner = (
  prompt: string,
  tools: readonly AgentTool[]
) => Promise<ToolInvocation[]>;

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
        const data = (await res.json()) as { AbstractText?: string; RelatedTopics?: unknown };
        // DuckDuckGo's Instant Answer API often has no abstract for a query; say so
        // plainly instead of pretending the web was searched and found nothing.
        if (data.AbstractText) return data.AbstractText;
        return data.RelatedTopics ? "No summary; related topics were returned." : "No instant answer.";
      }
      default:
        throw new Error("no executor for tool: " + String(inv.tool));
    }
  };
}

/**
 * Parse a planner reply into validated invocations.
 *
 * Models wrap JSON in prose or fences, and occasionally invent a tool name.
 * Anything that is not a known tool is dropped here rather than at execution
 * time, so a hallucinated tool cannot become a thrown error mid-loop.
 */
export function parseToolPlan(raw: string, available: readonly AgentTool[]): ToolInvocation[] {
  if (!raw) return [];
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end <= start) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const names = new Set(available.map((t) => t.name));
  const out: ToolInvocation[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const tool = String(record.tool ?? record.name ?? "").trim();
    if (!names.has(tool)) continue;
    const rawArgs = record.args ?? record.arguments ?? {};
    const args =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};
    out.push({ tool, args });
    if (out.length >= MAX_PLANNED_TOOLS) break;
  }
  return out;
}

export function buildPlanningPrompt(prompt: string, tools: readonly AgentTool[]): string {
  const catalogue = tools
    .map((t) => `- ${t.name}: ${t.description} args=${JSON.stringify(t.parameters)}`)
    .join("\n");
  return [
    "You choose tools for an assistant. Reply with ONLY a JSON array, no prose.",
    `At most ${MAX_PLANNED_TOOLS} calls, each shaped {"tool":"<name>","args":{...}}.`,
    "If no tool is needed, reply with exactly [].",
    "",
    "Available tools:",
    catalogue,
    "",
    "Request:",
    prompt,
  ].join("\n");
}

/** The default planner: use the flock itself to decide which tools to run. */
export function flockPlanner(deps: FlockDeps): ToolPlanner {
  return async (prompt, tools) => {
    if (tools.length === 0) return [];
    const result = await flyFlock(buildPlanningPrompt(prompt, tools), deps);
    if (!result.answer) return [];
    return parseToolPlan(result.answer, tools);
  };
}

export function truncate(text: string, limit: number = MAX_OBSERVATION_CHARS): string {
  return text.length <= limit ? text : text.slice(0, limit) + "…";
}

function buildSynthesisPrompt(prompt: string, observations: string[]): string {
  if (observations.length === 0) return prompt;
  const context = observations.map((o, i) => `[tool ${i + 1}] ${o}`).join("\n");
  return `${prompt}\n\nTool results:\n${context}`;
}

export async function runAgent(
  prompt: string,
  tools: readonly AgentTool[],
  execute: (inv: ToolInvocation) => Promise<string>,
  plan?: ToolPlanner
): Promise<{ effectivePrompt: string; toolIterations: number; invocations: ToolInvocation[] }> {
  let invocations: ToolInvocation[] = [];
  if (plan && tools.length > 0) {
    try {
      invocations = (await plan(prompt, tools)).slice(0, MAX_PLANNED_TOOLS);
    } catch {
      // A planner failure degrades to a plain answer, never a failed request.
      invocations = [];
    }
  }

  const observations: string[] = [];
  for (const inv of invocations) {
    try {
      observations.push(`[${inv.tool}] ${truncate(await execute(inv))}`);
    } catch (e) {
      // One broken tool must not lose the answer.
      observations.push(`[${inv.tool}] failed: ${truncate(String(e), 200)}`);
    }
  }

  return {
    effectivePrompt: buildSynthesisPrompt(prompt, observations),
    toolIterations: observations.length,
    invocations,
  };
}

export interface AgentDeps extends FlockDeps {
  ledger?: LedgerPort;
  userId?: string;
  tools?: readonly AgentTool[];
  executeTool: (inv: ToolInvocation) => Promise<string>;
  /** Injectable so tests (and other hosts) can plan without a network call. */
  planTools?: ToolPlanner;
}

export async function runAgentic(
  prompt: string,
  deps: AgentDeps
): Promise<AgentResult> {
  // `FlockDeps.now` is a timestamp, not a clock function. Callers used to pass
  // `host.now` (a function), which put "() => 1700..." inside the refId and made
  // `timestamp` a function — JSON.stringify then dropped it from the ledger.
  const now = deps.now ?? Date.now();
  const refId = "ref_" + now + "_" + Math.random().toString(36).slice(2, 8);
  const tools = deps.tools ?? [];
  const planner = deps.planTools ?? (tools.length > 0 ? flockPlanner(deps) : undefined);
  const agent = await runAgent(prompt, tools, deps.executeTool, planner);

  // Written before any provider is dialled for the answer: the contract is that
  // the request is recorded even when every bird is dead.
  await deps.ledger?.log({
    userId: deps.userId ?? "anonymous",
    refId,
    timestamp: now,
    action: "execute",
    details: JSON.stringify({
      toolsAllowed: tools.map((t) => t.name),
      toolsPlanned: agent.invocations.map((i) => i.tool),
    }),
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
