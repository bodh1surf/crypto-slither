/**
 * Server-side SOL/USD price. Cached, with a staleness guard: if the cached
 * price is older than PRICE_MAX_AGE_MS, `fresh()` returns null and callers
 * must block (cashout, withdrawal) or queue (deposit credit) rather than
 * convert at a stale rate. Prices are integer micro-USD per SOL.
 */
import { microUsdPerSol, type MicroUsdPerSol } from '@arena/shared';
import type { Logger } from '../logger.js';

export interface PriceQuote {
  price: MicroUsdPerSol;
  /** When the source published this price (ms since epoch). */
  publishTimeMs: number;
  source: string;
}

export interface PriceSource {
  fetch(): Promise<PriceQuote>;
}

/** Dev/test only. Refused on mainnet by config cross-checks. */
export class FixedPriceSource implements PriceSource {
  constructor(
    private readonly price: bigint,
    private readonly now: () => number = Date.now,
  ) {}
  fetch(): Promise<PriceQuote> {
    return Promise.resolve({
      price: microUsdPerSol(this.price),
      publishTimeMs: this.now(),
      source: 'fixed',
    });
  }
}

/** Convert Pyth's (integer price, exponent) to integer micro-USD without floats. */
export function pythToMicroUsd(price: string, expo: number): bigint {
  const p = BigInt(price);
  const shift = expo + 6; // micro = 10^-6
  if (shift >= 0) return p * 10n ** BigInt(shift);
  return p / 10n ** BigInt(-shift); // floor
}

export class HermesPriceSource implements PriceSource {
  constructor(
    private readonly baseUrl: string,
    private readonly feedId: string,
    private readonly apiKey: string | undefined,
  ) {}

  async fetch(): Promise<PriceQuote> {
    const url = `${this.baseUrl}/v2/updates/price/latest?ids[]=${encodeURIComponent(this.feedId)}&parsed=true`;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`hermes HTTP ${res.status}`);
    const body = (await res.json()) as {
      parsed?: { price?: { price?: string; expo?: number; publish_time?: number } }[];
    };
    const p = body.parsed?.[0]?.price;
    if (
      !p ||
      typeof p.price !== 'string' ||
      typeof p.expo !== 'number' ||
      typeof p.publish_time !== 'number'
    ) {
      throw new Error('hermes: malformed response');
    }
    const micro = pythToMicroUsd(p.price, p.expo);
    if (micro <= 0n) throw new Error('hermes: non-positive price');
    return {
      price: microUsdPerSol(micro),
      publishTimeMs: p.publish_time * 1000,
      source: 'pyth-hermes',
    };
  }
}

export class PriceFeed {
  private quote: PriceQuote | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly source: PriceSource,
    private readonly maxAgeMs: number,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  async refresh(): Promise<void> {
    try {
      const q = await this.source.fetch();
      if (!this.quote || q.publishTimeMs >= this.quote.publishTimeMs) this.quote = q;
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'price refresh failed');
    }
  }

  start(pollMs: number): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), pollMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** The cached quote if it is fresh enough to convert money at; otherwise null. */
  fresh(): PriceQuote | null {
    if (!this.quote) return null;
    return this.now() - this.quote.publishTimeMs <= this.maxAgeMs ? this.quote : null;
  }

  /** Latest quote regardless of age (display only, e.g. the reserves page). */
  latest(): PriceQuote | null {
    return this.quote;
  }
}
