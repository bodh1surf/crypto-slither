/**
 * Redis token bucket, atomic via a Lua script, so limits hold across every
 * server process. Fails open (allows) if Redis is unreachable, logging it:
 * rate limiting is a safety control, not an authorisation check.
 */
import type { Redis } from 'ioredis';
import type { Logger } from '../logger.js';
import type { RateLimiter } from './rateLimit.js';

const SCRIPT = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_per_ms = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local b = redis.call('HMGET', key, 't', 'at')
local tokens = tonumber(b[1]) or capacity
local at = tonumber(b[2]) or now
tokens = math.min(capacity, tokens + (now - at) * refill_per_ms)
local ok = 0
if tokens >= 1 then tokens = tokens - 1 ok = 1 end
redis.call('HSET', key, 't', tokens, 'at', now)
redis.call('PEXPIRE', key, math.ceil(capacity / refill_per_ms) + 1000)
return ok
`;

export class RedisTokenBucket implements RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly name: string,
    private readonly capacity: number,
    private readonly perMinute: number,
    private readonly log: Logger,
  ) {}

  async take(key: string): Promise<boolean> {
    try {
      const r = await this.redis.eval(
        SCRIPT,
        1,
        `rl:${this.name}:${key}`,
        this.capacity,
        this.perMinute / 60000,
        Date.now(),
      );
      return r === 1;
    } catch (err) {
      this.log.warn(
        { err: (err as Error).message, limiter: this.name },
        'redis rate limiter unavailable; allowing',
      );
      return true;
    }
  }
}
