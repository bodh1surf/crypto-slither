/**
 * Cashout settlement, implementation B. Deliberately independent of
 * settleA.ts and of the shared helpers: different control flow and its own
 * arithmetic, so a bug in one is unlikely to be repeated in the other.
 * The property test in test/settle.test.ts requires A and B to agree.
 */
import { cents } from '@arena/shared';
import type { SettleInput, SettleResult } from './settleA.js';

const MIN = 50n; // $0.50 written out independently of MIN_CASHOUT
const BPS_DENOMINATOR = 10000n;

export function settleB(input: SettleInput): SettleResult {
  const { carried, requested, rakeBps, rakeCap } = input;
  const valid = carried >= 0n && rakeBps >= 0n && rakeBps <= BPS_DENOMINATOR && rakeCap >= 0n;
  if (!valid) return { ok: false, reason: 'invalid_amount' };
  if (requested !== null && requested <= 0n) return { ok: false, reason: 'invalid_amount' };

  // Decide how much leaves the snake.
  let take: bigint;
  if (requested === null || requested >= carried) {
    take = carried;
  } else {
    const remainder = carried - requested;
    take = remainder >= MIN ? requested : carried;
  }
  if (take < MIN) return { ok: false, reason: 'below_minimum' };

  // Rake: subtract the remainder of the division rather than relying on truncation.
  const scaled = take * rakeBps;
  const uncapped = (scaled - (scaled % BPS_DENOMINATOR)) / BPS_DENOMINATOR;
  let rake = uncapped;
  if (rake > rakeCap) rake = rakeCap;
  const net = take - rake;
  if (net < 0n || net > take || take > carried) return { ok: false, reason: 'invalid_amount' };
  return {
    ok: true,
    gross: cents(take),
    rake: cents(rake),
    net: cents(net),
    remaining: cents(carried - take),
  };
}
