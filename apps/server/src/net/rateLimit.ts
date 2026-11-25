/**
 * Token-bucket rate limiters. MemoryTokenBucket for a single process and
 * tests; RedisTokenBucket (redisRateLimit.ts) so limits hold across processes.
 */
export interface RateLimiter {
  /** Resolves true if the action is allowed, consuming a token. */
  take(key: string): Promise<boolean>;
}

export class MemoryTokenBucket implements RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly refillPerMs: number;

  constructor(
    private readonly capacity: number,
    perMinute: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.refillPerMs = perMinute / 60000;
  }

  take(key: string): Promise<boolean> {
    return Promise.resolve(this.takeSync(key));
  }

  takeSync(key: string): boolean {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: t };
    b.tokens = Math.min(this.capacity, b.tokens + (t - b.at) * this.refillPerMs);
    b.at = t;
    const ok = b.tokens >= 1;
    if (ok) b.tokens -= 1;
    this.buckets.set(key, b);
    if (this.buckets.size > 100_000) this.prune(t);
    return ok;
  }

  private prune(t: number): void {
    for (const [k, b] of this.buckets) {
      if (b.tokens + (t - b.at) * this.refillPerMs >= this.capacity) this.buckets.delete(k);
    }
  }
}
