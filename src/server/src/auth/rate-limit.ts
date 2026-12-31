export interface RateLimitResult {
  ok: boolean;
  retryAfterSeconds: number;
}

type Bucket = { count: number; resetAt: number };

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  constructor(limit: number, windowMs: number, maxBuckets = 10_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxBuckets = maxBuckets;
  }

  check(key: string, now = Date.now()): RateLimitResult {
    this.pruneIfLarge(now);
    const b = this.buckets.get(key);
    if (!b || b.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { ok: true, retryAfterSeconds: 0 };
    }
    if (b.count >= this.limit) {
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
    }
    b.count += 1;
    return { ok: true, retryAfterSeconds: 0 };
  }

  private pruneIfLarge(now: number): void {
    if (this.buckets.size <= this.maxBuckets) return;
    for (const [k, b] of this.buckets) {
      if (b.resetAt <= now) this.buckets.delete(k);
    }
    // shortcut: when still oversized after expiry prune, drop oldest entries; limits memory, upgrade to LRU if needed
    if (this.buckets.size <= this.maxBuckets) return;
    const over = this.buckets.size - this.maxBuckets;
    let i = 0;
    for (const k of this.buckets.keys()) {
      this.buckets.delete(k);
      i += 1;
      if (i >= over) break;
    }
  }
}

// Per-IP and per-username buckets for auth endpoints.
export const authIpLimiter = new RateLimiter(30, 10 * 60 * 1000);
export const authUserLimiter = new RateLimiter(10, 10 * 60 * 1000);
