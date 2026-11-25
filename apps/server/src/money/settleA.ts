/**
 * Cashout settlement, implementation A. Written independently of settleB.ts;
 * a property test asserts both agree on every input. Change both or neither.
 *
 * Rules:
 *  - The amount cashed out is the whole carried value, or (partial cashout)
 *    the requested amount. A partial request that would leave between 1 cent
 *    and MIN_CASHOUT - 1 on the snake cashes out everything instead, so the
 *    house never takes a remainder from a live player.
 *  - The gross must be at least MIN_CASHOUT, else the cashout is rejected.
 *  - rake = min(floor(gross * rakeBps / 10000), rakeCap); net = gross - rake.
 *  - Payout can never exceed carried value: gross <= carried, net <= gross.
 */
import { MIN_CASHOUT, bpsOf, cents, type UsdCents } from '@arena/shared';

export interface SettleInput {
  carried: UsdCents;
  /** Requested partial amount; null = everything. */
  requested: UsdCents | null;
  rakeBps: bigint;
  rakeCap: UsdCents;
}

export type SettleResult =
  | { ok: true; gross: UsdCents; rake: UsdCents; net: UsdCents; remaining: UsdCents }
  | { ok: false; reason: 'below_minimum' | 'invalid_amount' };

export function settleA(i: SettleInput): SettleResult {
  if (i.carried < 0n || i.rakeBps < 0n || i.rakeBps > 10000n || i.rakeCap < 0n) {
    return { ok: false, reason: 'invalid_amount' };
  }
  let gross = i.carried;
  if (i.requested !== null) {
    if (i.requested <= 0n) return { ok: false, reason: 'invalid_amount' };
    gross = i.requested < i.carried ? i.requested : i.carried;
    const left = i.carried - gross;
    if (left > 0n && left < MIN_CASHOUT) gross = i.carried;
  }
  if (gross < MIN_CASHOUT) return { ok: false, reason: 'below_minimum' };
  const pct = bpsOf(gross, i.rakeBps);
  const rake = pct < i.rakeCap ? pct : i.rakeCap;
  return { ok: true, gross, rake, net: cents(gross - rake), remaining: cents(i.carried - gross) };
}
