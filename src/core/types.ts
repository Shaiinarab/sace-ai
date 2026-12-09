// zceaai — shared core types. No runtime imports here: this file must load on
// Node, Workers, and any other host without pulling a binding.

export type SecretReader = (name: string) => string | undefined;

export interface ProviderCallResult {
  ok: boolean;
  answer?: string;
  error?: string;
}

export interface ProviderContext {
  fetch: (url: string, init?: RequestInitLike) => Promise<ResponseLike>;
  secret: SecretReader;
}

export interface RequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** AbortSignal, so a provider call can be bounded instead of hanging forever. */
  signal?: any;
}

export interface ResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export interface Provider {
  id: string;
  name: string;
  model: string;
  priority: number;
  requires?: string;
  call(prompt: string, ctx: ProviderContext): Promise<ProviderCallResult>;
}

export interface FlockAttempt {
  birdId: string;
  ok: boolean;
  error?: string;
  reason?: "answered" | "failed" | "skipped_dormant" | "skipped_cooldown";
}

export interface FlockResult {
  answer: string;
  answeredBy: string;
  attempts: FlockAttempt[];
}

export interface LedgerEntry {
  userId: string;
  refId: string;
  timestamp: number;
  action: string;
  details: string;
}

export interface LedgerPort {
  log(entry: LedgerEntry): Promise<void> | void;
}

export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, { type: string; description: string }>;
}

export interface ToolInvocation {
  tool: string;
  args: Record<string, unknown>;
}

export interface AgentResult {
  answer: string;
  answeredBy: string;
  attempts: FlockAttempt[];
  toolIterations: number;
  refId: string;
}