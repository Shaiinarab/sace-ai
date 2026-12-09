// zceaai — provider cooldown. A bird that just failed should not be dialled on
// every single request: with six providers, one dead bird adds its full timeout
// to every answer. Backoff is per-provider and self-healing (success clears it).

export interface CooldownStore {
  /** Epoch ms until which this provider should be skipped. 0 means "try now". */
  until(providerId: string): number;
  /** Record one attempt; success clears any accumulated penalty. */
  record(providerId: string, ok: boolean, error?: string, now?: number): void;
  /** Introspection for /health and tests. */
  snapshot(): Record<string, { failures: number; until: number }>;
}

const DEFAULT_BASE_MS = 30_000;
const DEFAULT_MAX_MS = 15 * 60_000;

export function createCooldownStore(
  options: { baseMs?: number; maxMs?: number } = {}
): CooldownStore {
  const baseMs = options.baseMs ?? DEFAULT_BASE_MS;
  const maxMs = options.maxMs ?? DEFAULT_MAX_MS;
  const state = new Map<string, { failures: number; until: number }>();

  return {
    until(providerId: string): number {
      return state.get(providerId)?.until ?? 0;
    },

    record(providerId: string, ok: boolean, _error?: string, now?: number): void {
      if (ok) {
        // Self-healing: one success is enough evidence to try the bird again.
        state.delete(providerId);
        return;
      }
      const at = now ?? Date.now();
      const previous = state.get(providerId);
      const failures = (previous?.failures ?? 0) + 1;
      // Exponential: 30s, 60s, 120s ... capped at 15 minutes.
      const delay = Math.min(baseMs * 2 ** (failures - 1), maxMs);
      state.set(providerId, { failures, until: at + delay });
    },

    snapshot() {
      return Object.fromEntries(state);
    },
  };
}
