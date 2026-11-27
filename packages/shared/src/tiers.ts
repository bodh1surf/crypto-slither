/**
 * Stake tiers. USD throughout (see DECISIONS.md "Currency").
 * Rake: 10% of the whole cashout, stake included, capped per cashout.
 */
import { cents, type UsdCents } from './money.js';

export interface Tier {
  id: 'usd1' | 'usd10' | 'usd100';
  stake: UsdCents;
  rakeBps: bigint;
  rakeCap: UsdCents;
}

export const TIERS: Record<Tier['id'], Tier> = {
  usd1: { id: 'usd1', stake: cents(100n), rakeBps: 1000n, rakeCap: cents(200n) },
  // $10 replaces the spec's $5 (parity with the competitor); same $2 cap as the other small tier.
  usd10: { id: 'usd10', stake: cents(1000n), rakeBps: 1000n, rakeCap: cents(200n) },
  usd100: { id: 'usd100', stake: cents(10000n), rakeBps: 1000n, rakeCap: cents(500n) },
};

/** Minimum gross cashout. */
export const MIN_CASHOUT = cents(50n);
/** Membership rake (built, flag off). */
export const MEMBER_RAKE_BPS = 500n;
/** Ticks from cashout start to completion (3 s at 20 Hz). */
export const CASHOUT_TICKS = 60;
/** After cancelling, a new cashout cannot start for this many ticks (1 s). */
export const CASHOUT_RECLICK_COOLDOWN_TICKS = 20;
