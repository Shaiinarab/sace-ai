// zceaai — per-client rate limiting.
//
// The public surface is a free LLM proxy. Without a limiter, one script with a
// loop can exhaust every provider's free tier in a minute and leave the bot
// answering "no provider answered" for the rest of the day. A cooldown protects
// the provider from itself; this protects everyone else from each other.
//
// Deliberately in-memory: this runs on Workers, where state is per-isolate, so it
// is a per-edge-population guard rather than a global quota. That is the honest
// trade — a global limiter would need a Durable Object or KV and a network hop on
// every request. It still cuts accidental loops and casual abuse, and the cost of
// guessing wrong is a slightly generous limit, not a broken service.

export interface RateLimiterOptions {
  /** Requests allowed per key per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Hard cap on tracked keys, so a spoofed-XFF flood cannot grow the map without bound. */
  maxKeys?: number;
}

export interface RateLimitDecision {
  /** True when the request may proceed. */
  allowed: boolean;
  /** Requests left in the current window. */
  remaining: number;
  /** Seconds to wait before retrying; 1 when allowed. */
  retryAfter: number;
}

export interface RateLimiter {
  check(key: string, now: number): RateLimitDecision;
  /** Visible for tests and for a future admin view. */
  size(): number;
  reset(): void;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const limit = Math.max(1, Math.floor(options.limit));
  const windowMs = Math.max(1, Math.floor(options.windowMs));
  const maxKeys = Math.max(1, Math.floor(options.maxKeys ?? 5_000));
  const hits = new Map<string, number[]>();

  function prune(timestamps: number[], now: number): number[] {
    // Keep only what falls inside the window. Timestamps are appended in order,
    // so the oldest are at the front.
    let index = 0;
    while (index < timestamps.length && timestamps[index]! <= now - windowMs) index++;
    return index === 0 ? timestamps : timestamps.slice(index);
  }

  function evictIfCrowded(now: number): void {
    if (hits.size <= maxKeys) return;
    // Drop fully-expired entries first; only then drop the oldest key outright.
    for (const [key, stamps] of hits) {
      if (stamps.length === 0 || stamps[stamps.length - 1]! <= now - windowMs) hits.delete(key);
    }
    while (hits.size > maxKeys) {
      const oldest = hits.keys().next().value;
      if (oldest === undefined) break;
      hits.delete(oldest);
    }
  }

  return {
    check(key: string, now: number): RateLimitDecision {
      const existing = prune(hits.get(key) ?? [], now);

      if (existing.length >= limit) {
        hits.set(key, existing);
        // The window frees up when its oldest hit ages out.
        const waitMs = existing[0]! + windowMs - now;
        return { allowed: false, remaining: 0, retryAfter: Math.max(1, Math.ceil(waitMs / 1000)) };
      }

      existing.push(now);
      hits.set(key, existing);
      evictIfCrowded(now);
      return { allowed: true, remaining: limit - existing.length, retryAfter: 1 };
    },

    size(): number {
      return hits.size;
    },

    reset(): void {
      hits.clear();
    },
  };
}

/**
 * Best-effort client identity.
 *
 * `x-forwarded-for` is client-controlled when the app is reachable directly, so
 * this is a coarse bucket key, never an authorization decision. The first hop is
 * used because that is the value the edge proxy prepends; later entries can be
 * anything the caller made up.
 */
export function clientId(headers: Record<string, string>): string {
  const forwarded = headers["x-forwarded-for"] ?? headers["x-real-ip"] ?? "";
  const first = forwarded.split(",")[0]?.trim();
  if (first) return first;
  return "unknown";
}
