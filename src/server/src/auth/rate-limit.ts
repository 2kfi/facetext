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
    const existing = this.buckets.get(key);
    if (existing && existing.resetAt > now) {
      // Touch on check: preserve active bucket and refresh insertion order.
      this.buckets.delete(key);
      this.buckets.set(key, existing);
      if (existing.count >= this.limit) {
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
      }
      existing.count += 1;
      return { ok: true, retryAfterSeconds: 0 };
    }
    if (existing) this.buckets.delete(key);

    // Bound growth: prune expired; if still full, reject new keys instead of evicting active buckets.
    if (this.buckets.size >= this.maxBuckets) this.pruneExpired(now);
    if (this.buckets.size >= this.maxBuckets) {
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(this.windowMs / 1000)) };
    }

    this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
    return { ok: true, retryAfterSeconds: 0 };
  }

  private pruneExpired(now: number): void {
    for (const [k, b] of this.buckets) {
      if (b.resetAt <= now) this.buckets.delete(k);
    }
  }
}

// Per-IP and per-username buckets for auth endpoints.
export const authIpLimiter = new RateLimiter(30, 10 * 60 * 1000);
export const authUserLimiter = new RateLimiter(10, 10 * 60 * 1000);
