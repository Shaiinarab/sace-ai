// zceaai — fly the flock. Priority order, honest degradation, cooldown, failover.
// Pure: every capability arrives as an argument, so this runs on any host.

import type {
  FlockAttempt,
  FlockResult,
  Provider,
  ProviderContext,
} from "./types.ts";

export interface FlockDeps {
  providers: readonly Provider[];
  ctx: ProviderContext;
  cooldownUntil?: (providerId: string) => number;
  record?: (providerId: string, ok: boolean, error?: string) => void;
  now?: number;
}

export async function flyFlock(prompt: string, deps: FlockDeps): Promise<FlockResult> {
  const now = deps.now ?? Date.now();
  const attempts: FlockAttempt[] = [];
  const ordered = [...deps.providers].sort((a, b) => a.priority - b.priority);

  for (const provider of ordered) {
    if (provider.requires && !deps.ctx.secret(provider.requires)) {
      attempts.push({ birdId: provider.id, ok: false, error: "dormant", reason: "skipped_dormant" });
      continue;
    }
    if (deps.cooldownUntil && deps.cooldownUntil(provider.id) > now) {
      attempts.push({ birdId: provider.id, ok: false, error: "cooling_down", reason: "skipped_cooldown" });
      continue;
    }
    let result;
    try {
      result = await provider.call(prompt, deps.ctx);
    } catch (e) {
      result = { ok: false, error: String(e) };
    }
    attempts.push({
      birdId: provider.id,
      ok: result.ok,
      ...(result.ok ? {} : { error: result.error ?? "unknown" }),
      reason: result.ok ? "answered" : "failed",
    });
    deps.record?.(provider.id, result.ok, result.error);
    if (result.ok && result.answer) {
      return { answer: result.answer, answeredBy: provider.id, attempts };
    }
  }

  return { answer: "", answeredBy: "none", attempts };
}