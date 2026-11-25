import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  Chance,
  Rng,
  MAX_TURN_PER_TICK,
  SPEED_PER_TICK,
  BOOST_MULTIPLIER,
  START_MASS,
  angleDelta,
  bpsOf,
  cents,
  clampTurn,
  createBody,
  decodeInput,
  decodeSnapshot,
  encodeInput,
  encodeSnapshot,
  formatUsd,
  mulDivFloor,
  parseClientControl,
  sanitizeName,
  splitExact,
  stepSnake,
  sumCents,
  type Snapshot,
} from '../src/index.js';

describe('money', () => {
  it('mulDivFloor floors and rejects negatives', () => {
    expect(mulDivFloor(199n, 1n, 2n)).toBe(99n);
    expect(() => mulDivFloor(-1n, 1n, 1n)).toThrow();
    expect(() => mulDivFloor(1n, 1n, 0n)).toThrow();
  });

  it('bpsOf floors fees in the player favour', () => {
    expect(bpsOf(cents(105n), 1000n)).toBe(10n); // 10.5 -> 10
    expect(bpsOf(cents(9n), 1000n)).toBe(0n);
  });

  it('splitExact always sums to the total', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 1n, max: 500n }),
        (t, n) => {
          const parts = splitExact(cents(t), n);
          expect(parts.length).toBe(Number(n));
          expect(sumCents(parts)).toBe(t);
          const min = parts.reduce((a, b) => (b < a ? b : a));
          const max = parts.reduce((a, b) => (b > a ? b : a));
          expect(max - min <= 1n).toBe(true);
        },
      ),
    );
  });

  it('formats USD', () => {
    expect(formatUsd(cents(0n))).toBe('$0.00');
    expect(formatUsd(cents(105n))).toBe('$1.05');
    expect(formatUsd(cents(-250n))).toBe('-$2.50');
  });
});

describe('chance', () => {
  it('is deterministic per seed', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    for (let i = 0; i < 100; i++) expect(a.nextU32()).toBe(b.nextU32());
  });

  it('reports every derived seed and separates streams', () => {
    const log: string[] = [];
    const c = new Chance(7, (s, n, seed) => log.push(`${s}:${n}:${seed}`));
    const r1 = c.stream('spawn').next();
    const r2 = c.stream('spawn').next();
    c.stream('pellet');
    expect(r1).not.toBe(r2);
    expect(log).toHaveLength(3);
    const again = new Chance(7);
    expect(again.stream('spawn').next()).toBe(r1);
  });

  it('next() is within [0,1)', () => {
    const r = new Rng(1);
    for (let i = 0; i < 10000; i++) {
      const v = r.next();
      expect(v >= 0 && v < 1).toBe(true);
    }
  });
});

describe('sim', () => {
  it('clamps turn rate', () => {
    expect(clampTurn(0, Math.PI / 2, MAX_TURN_PER_TICK)).toBeCloseTo(MAX_TURN_PER_TICK);
    expect(clampTurn(0, -Math.PI / 2, MAX_TURN_PER_TICK)).toBeCloseTo(-MAX_TURN_PER_TICK);
    expect(clampTurn(0, 0.05, MAX_TURN_PER_TICK)).toBeCloseTo(0.05);
    // Wraps across PI the short way.
    expect(angleDelta(3.1, -3.1)).toBeCloseTo(2 * Math.PI - 6.2);
  });

  it('moves at a fixed speed regardless of input, boost only when allowed', () => {
    const s = { angle: 0, points: createBody(0, 0, 0, START_MASS), mass: START_MASS };
    const r = stepSnake(s, { seq: 1, angle: 0, boost: true });
    expect(r.boosted).toBe(false); // START_MASS is below boost threshold
    expect(s.points[0]).toBeCloseTo(SPEED_PER_TICK);
    s.mass = 500;
    const r2 = stepSnake(s, { seq: 2, angle: 0, boost: true });
    expect(r2.boosted).toBe(true);
    expect(s.points[0]).toBeCloseTo(SPEED_PER_TICK * (1 + BOOST_MULTIPLIER));
  });

  it('flags and clamps impossible turns, ignores NaN angles', () => {
    const s = { angle: 0, points: createBody(0, 0, 0, START_MASS), mass: START_MASS };
    expect(stepSnake(s, { seq: 1, angle: 3, boost: false }).turnClamped).toBe(true);
    const before = s.angle;
    stepSnake(s, { seq: 2, angle: Number.NaN, boost: false });
    expect(s.angle).toBe(before);
  });

  it('is deterministic', () => {
    const run = () => {
      const s = { angle: 0, points: createBody(100, 100, 0, 300), mass: 300 };
      const r = new Rng(9);
      for (let i = 0; i < 500; i++)
        stepSnake(s, { seq: i, angle: r.range(-4, 4), boost: r.bool() });
      return s.points;
    };
    expect(run()).toEqual(run());
  });
});

describe('protocol', () => {
  it('round-trips input', () => {
    const m = decodeInput(new Uint8Array(encodeInput({ seq: 77, angle: 1.25, boost: true })));
    expect(m).toEqual({ seq: 77, angle: 1.25, boost: true });
  });

  it('rejects malformed input', () => {
    expect(decodeInput(new Uint8Array(3))).toBeNull();
    const bad = new Uint8Array(encodeInput({ seq: 1, angle: Number.NaN, boost: false }));
    expect(decodeInput(bad)).toBeNull();
  });

  it('round-trips a snapshot', () => {
    const snap: Snapshot = {
      tick: 1234,
      ackSeq: 55,
      selfId: 3,
      wallRadius: 1500.5,
      tickCost: 12,
      snakes: [{ id: 3, flags: 1, mass: 200, angle: 0.5, valueCents: 150n, points: [1, 2, 3, 4] }],
      pellets: [{ x: 10, y: -20, mass: 2 }],
      orbs: [{ id: 9, x: 5, y: 6, valueCents: 7n }],
    };
    const out = decodeSnapshot(new Uint8Array(encodeSnapshot(snap)));
    expect(out).not.toBeNull();
    expect(out?.tick).toBe(1234);
    expect(out?.snakes[0]?.valueCents).toBe(150n);
    expect(Array.from(out?.snakes[0]?.points ?? [])).toEqual([1, 2, 3, 4]);
    expect(out?.orbs[0]).toEqual({ id: 9, x: 5, y: 6, valueCents: 7n });
  });

  it('encodes "pellets unchanged" as null', () => {
    const snap: Snapshot = {
      tick: 1,
      ackSeq: 0,
      selfId: 0,
      wallRadius: 1,
      tickCost: 0,
      snakes: [],
      pellets: null,
      orbs: [],
    };
    expect(decodeSnapshot(new Uint8Array(encodeSnapshot(snap)))?.pellets).toBeNull();
  });

  it('validates control messages', () => {
    expect(parseClientControl('not json')).toBeNull();
    expect(parseClientControl('{"t":"hello","v":1,"name":"bob"}')).toEqual({
      t: 'hello',
      v: 1,
      name: 'bob',
    });
    expect(parseClientControl('{"t":"hello","v":1,"name":"bob","token":"x"}')).toBeNull();
    expect(parseClientControl('{"t":"hello","v":999,"name":"bob"}')).toBeNull();
    expect(sanitizeName('  <script>  ')).toBe('script');
    expect(sanitizeName('a'.repeat(40))).toHaveLength(16);
  });
});

describe('SOL/USD conversion', () => {
  it('converts lamports to cents and back without ever overpaying', async () => {
    const { lamportsToCentsFloor, centsToLamportsFloor, lamports, microUsdPerSol } =
      await import('../src/index.js');
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 18n }),
        fc.bigInt({ min: 1_000_000n, max: 10_000_000_000n }), // $1 .. $10,000 per SOL
        (l, p) => {
          const price = microUsdPerSol(p);
          const c = lamportsToCentsFloor(lamports(l), price);
          // Converting the credited cents back can never exceed what was deposited.
          expect(centsToLamportsFloor(c, price) <= l).toBe(true);
        },
      ),
    );
    expect(lamportsToCentsFloor(lamports(1_000_000_000n), microUsdPerSol(150_000_000n))).toBe(
      15000n,
    );
    expect(centsToLamportsFloor(cents(15000n), microUsdPerSol(150_000_000n))).toBe(1_000_000_000n);
  });
});
