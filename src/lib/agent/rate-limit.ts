// In-memory sliding-window rate limiter.
// BEST EFFORT on serverless: each warm instance keeps its own map, instances
// do not share state, and a cold start resets it. It stops casual abuse and
// runaway loops, not a distributed attacker. The hard cost caps (message
// limits, output tokens, Gemini free-tier quota) are the real backstop.

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 5000,
  ) {}

  check(key: string, now: number = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);

    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(0, recent[0] + this.windowMs - now) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > this.maxKeys) this.prune(cutoff);
    return { allowed: true, remaining: this.limit - recent.length, retryAfterMs: 0 };
  }

  private prune(cutoff: number): void {
    for (const [key, times] of this.hits) {
      if (times.every((t) => t <= cutoff)) this.hits.delete(key);
    }
    // Still over the cap: drop the oldest keys (Map keeps insertion order).
    while (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }

  get size(): number {
    return this.hits.size;
  }
}

/** Client address as seen by the platform proxy. Never logged or stored beyond the map key. */
export function clientKey(headers: Headers): string {
  const real = headers.get('x-real-ip')?.trim();
  if (real) return real.slice(0, 64);
  const fwd = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (fwd || 'unknown').slice(0, 64);
}
