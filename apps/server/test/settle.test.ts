import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MEMBER_RAKE_BPS, TIERS, cents } from '@arena/shared';
import { settleA, type SettleInput } from '../src/money/settleA.js';
import { settleB } from '../src/money/settleB.js';

const tier1 = TIERS.usd1;
const full = (carried: bigint): SettleInput => ({
  carried: cents(carried),
  requested: null,
  rakeBps: tier1.rakeBps,
  rakeCap: tier1.rakeCap,
});

describe('settlement (both implementations)', () => {
  for (const [name, settle] of [
    ['A', settleA],
    ['B', settleB],
  ] as const) {
    describe(name, () => {
      it('charges 10% of the whole cashout, stake included', () => {
        expect(settle(full(100n))).toEqual({
          ok: true,
          gross: 100n,
          rake: 10n,
          net: 90n,
          remaining: 0n,
        });
        expect(settle(full(111n))).toMatchObject({ rake: 11n, net: 100n }); // break-even = stake / 0.9
      });
      it('floors the rake (rounding favours the player)', () => {
        expect(settle(full(119n))).toMatchObject({ rake: 11n, net: 108n });
      });
      it('caps the rake: $2 at $1/$5, $5 at $100', () => {
        expect(settle(full(5000n))).toMatchObject({ rake: 200n, net: 4800n });
        const big = { ...full(100_000n), rakeCap: TIERS.usd100.rakeCap };
        expect(settle(big)).toMatchObject({ rake: 500n, net: 99_500n });
      });
      it('blocks cashouts below $0.50', () => {
        expect(settle(full(49n))).toEqual({ ok: false, reason: 'below_minimum' });
        expect(settle(full(50n))).toMatchObject({ ok: true, rake: 5n });
      });
      it('partial: banks the requested amount and leaves the rest on the snake', () => {
        expect(settle({ ...full(800n), requested: cents(500n) })).toEqual({
          ok: true,
          gross: 500n,
          rake: 50n,
          net: 450n,
          remaining: 300n,
        });
      });
      it('partial: a remainder below $0.50 cashes out everything instead', () => {
        expect(settle({ ...full(520n), requested: cents(500n) })).toMatchObject({
          gross: 520n,
          remaining: 0n,
        });
      });
      it('partial: a request above the carried value takes only what is carried', () => {
        expect(settle({ ...full(300n), requested: cents(9999n) })).toMatchObject({
          gross: 300n,
          remaining: 0n,
        });
      });
      it('rejects nonsense input', () => {
        expect(settle({ ...full(100n), requested: cents(0n) })).toEqual({
          ok: false,
          reason: 'invalid_amount',
        });
        expect(settle(full(-1n))).toEqual({ ok: false, reason: 'invalid_amount' });
      });
      it('membership rate is 5%', () => {
        expect(settle({ ...full(1000n), rakeBps: MEMBER_RAKE_BPS })).toMatchObject({ rake: 50n });
      });
    });
  }

  it('A and B agree on 100,000 random inputs, and payout never exceeds carried value', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -5n, max: 10_000_000n }),
        fc.option(fc.bigInt({ min: -5n, max: 10_000_000n }), { nil: null }),
        fc.constantFrom(0n, 500n, 1000n, 10000n, 10001n),
        fc.constantFrom(0n, 200n, 500n, 1_000_000n),
        (carried, requested, rakeBps, rakeCap) => {
          const input: SettleInput = {
            carried: cents(carried),
            requested: requested === null ? null : cents(requested),
            rakeBps,
            rakeCap: cents(rakeCap),
          };
          const a = settleA(input);
          const b = settleB(input);
          expect(b).toEqual(a);
          if (a.ok) {
            expect(a.gross <= input.carried).toBe(true);
            expect(a.net <= a.gross).toBe(true);
            expect(a.rake >= 0n && a.rake <= input.rakeCap).toBe(true);
            expect(a.gross + a.remaining).toBe(input.carried);
            expect(a.rake + a.net).toBe(a.gross);
          }
        },
      ),
      { numRuns: 100_000 },
    );
    // Pure CPU work (100,000 cases): give it room on slower machines instead of fewer cases.
  }, 120_000);
});
