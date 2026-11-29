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
  formatSolShort,
  formatUsd,
  lamports,
  mulDivFloor,
  parseClientControl,
  sanitizeName,
  splitExact,
  stepSnake,
  sumCents,
  BodyTracker,
  KEYFRAME_EVERY_TICKS,
  assembleSnapshot,
  encodeSnakeRecord,
  decodeHeaderAndSnake,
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
    expect(formatUsd(cents(257279n))).toBe('$2,572.79');
    expect(formatUsd(cents(123456789n))).toBe('$1,234,567.89');
    expect(formatUsd(cents(-100000n))).toBe('-$1,000.00');
    expect(formatUsd(cents(99999n))).toBe('$999.99');
    expect(formatSolShort(lamports(0n))).toBe('0 SOL');
    expect(formatSolShort(lamports(6_666_666n))).toBe('0.0066 SOL');
    expect(formatSolShort(lamports(1_234_567_890n))).toBe('1.2345 SOL');
    expect(formatSolShort(lamports(2_000_000_000n))).toBe('2 SOL');
    expect(formatSolShort(lamports(5_000n))).toBe('<0.0001 SOL');
    expect(formatSolShort(lamports(-5_000n))).toBe('-<0.0001 SOL');
    expect(formatSolShort(lamports(5_000n), 0)).toBe('<0.1 SOL'); // clamped to 1..9 places
    expect(formatSolShort(lamports(1n), 12)).toBe('0.000000001 SOL');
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

  it('round-trips a keyframe snapshot', () => {
    const out = decodeSnapshot(
      new Uint8Array(
        encodeSnapshot({
          tick: 1234,
          ackSeq: 55,
          selfId: 3,
          wallRadius: 1500.5,
          tickCost: 12,
          snakes: [
            {
              id: 3,
              flags: 1,
              mass: 200,
              angle: 0.5,
              valueCents: 150n,
              points: [1.25, 2.5, 3.4, 4.6],
            },
          ],
          pellets: [{ x: 10, y: -20, mass: 2 }],
          orbs: [{ x: 5, y: 6, valueCents: 7n }],
        }),
      ),
    );
    expect(out?.tick).toBe(1234);
    const sn = out?.snakes[0];
    expect(sn?.valueCents).toBe(150n);
    expect(sn?.flags).toBe(1); // keyframe bit stripped
    // Head exact (float32), body quantised to whole pixels.
    expect(Array.from(sn?.points ?? [])).toEqual([1.25, 2.5, 3, 5]);
    expect(out?.orbs?.[0]).toEqual({ x: 5, y: 6, valueCents: 7n });
  });

  it('encodes "unchanged" pellets and orbs as null', () => {
    const out = decodeSnapshot(
      new Uint8Array(
        encodeSnapshot({
          tick: 1,
          ackSeq: 0,
          selfId: 0,
          wallRadius: 1,
          tickCost: 0,
          snakes: [],
          pellets: null,
          orbs: null,
        }),
      ),
    );
    expect(out?.pellets).toBeNull();
    expect(out?.orbs).toBeNull();
  });

  it('head-only deltas rebuild the same body the server has (within 1px)', () => {
    const server = { angle: 0, points: createBody(0, 0, 0, 800), mass: 800 };
    const tracker = new BodyTracker();
    const r = new Rng(3);
    let worst = 0;
    for (let t = 0; t < 400; t++) {
      stepSnake(server, {
        seq: t,
        angle: server.angle + r.range(-0.4, 0.4),
        boost: r.next() < 0.2,
      });
      if (t % 50 === 0) server.mass += 40; // growth between keyframes
      const view = {
        id: 7,
        flags: 0,
        mass: server.mass,
        angle: server.angle,
        valueCents: 100n,
        points: server.points,
      };
      const key = t % KEYFRAME_EVERY_TICKS === 0;
      const header = { tick: t, ackSeq: 0, selfId: 7, wallRadius: 5000, tickCost: 0 };
      const snap = decodeSnapshot(
        new Uint8Array(assembleSnapshot(header, [encodeSnakeRecord(view, key)], null, null)),
      );
      const [rebuilt] = tracker.apply(snap?.snakes ?? []);
      expect(rebuilt?.points.length).toBe(server.points.length);
      for (let i = 0; i < server.points.length; i++) {
        worst = Math.max(
          worst,
          Math.abs((rebuilt?.points[i] as number) - (server.points[i] as number)),
        );
      }
    }
    expect(worst).toBeLessThan(1.5);
  });

  it('names travel with keyframes and survive head-only updates', () => {
    const view = {
      id: 4,
      flags: 0,
      mass: 100,
      angle: 0,
      valueCents: 1n,
      points: createBody(0, 0, 0, 100),
      name: 'Zoë 🐍',
    };
    const header = { tick: 1, ackSeq: 0, selfId: 0, wallRadius: 1, tickCost: 0 };
    const tracker = new BodyTracker();
    const key = decodeSnapshot(
      new Uint8Array(assembleSnapshot(header, [encodeSnakeRecord(view, true)], null, null)),
    );
    expect(key?.snakes[0]?.name).toBe('Zoë 🐍');
    expect(tracker.apply(key?.snakes ?? [])[0]?.name).toBe('Zoë 🐍');
    const delta = decodeSnapshot(
      new Uint8Array(assembleSnapshot(header, [encodeSnakeRecord(view, false)], null, null)),
    );
    expect(delta?.snakes[0]?.name).toBeNull();
    expect(tracker.apply(delta?.snakes ?? [])[0]?.name).toBe('Zoë 🐍');
  });

  it('skins travel with keyframes', () => {
    const view = {
      id: 5,
      flags: 0,
      mass: 100,
      angle: 0,
      valueCents: 1n,
      points: createBody(0, 0, 0, 100),
      name: 'x',
      skin: 4,
    };
    const header = { tick: 1, ackSeq: 0, selfId: 0, wallRadius: 1, tickCost: 0 };
    const tracker = new BodyTracker();
    const key = decodeSnapshot(
      new Uint8Array(assembleSnapshot(header, [encodeSnakeRecord(view, true)], null, null)),
    );
    expect(key?.snakes[0]?.skin).toBe(4);
    const delta = decodeSnapshot(
      new Uint8Array(assembleSnapshot(header, [encodeSnakeRecord(view, false)], null, null)),
    );
    tracker.apply(key?.snakes ?? []);
    expect(tracker.apply(delta?.snakes ?? [])[0]?.skin).toBe(4);
  });

  it('the bot decoder finds one snake among keyframes with names', () => {
    const a = {
      id: 1,
      flags: 0,
      mass: 300,
      angle: 0,
      valueCents: 1n,
      points: createBody(0, 0, 0, 300),
      name: 'alpha',
    };
    const b = {
      id: 2,
      flags: 0,
      mass: 100,
      angle: 1,
      valueCents: 2n,
      points: createBody(50, 50, 1, 100),
      name: 'b',
    };
    const header = { tick: 9, ackSeq: 3, selfId: 2, wallRadius: 1, tickCost: 0 };
    const bytes = new Uint8Array(
      assembleSnapshot(
        header,
        [encodeSnakeRecord(a, true), encodeSnakeRecord(b, false)],
        null,
        null,
      ),
    );
    const d = decodeHeaderAndSnake(bytes, 2);
    expect(d?.header.ackSeq).toBe(3);
    expect(d?.snake?.valueCents).toBe(2n);
    expect(d?.snake?.headX).toBe(50);
  });

  it('a head-only record is much smaller than a keyframe', () => {
    const view = {
      id: 1,
      flags: 0,
      mass: 2000,
      angle: 0,
      valueCents: 1n,
      points: createBody(0, 0, 0, 2000),
    };
    expect(encodeSnakeRecord(view, false).byteLength).toBe(25);
    expect(encodeSnakeRecord(view, true).byteLength).toBeGreaterThan(1000);
  });

  it('validates control messages', () => {
    expect(parseClientControl('not json')).toBeNull();
    expect(parseClientControl('{"t":"hello","v":2,"name":"bob"}')).toEqual({
      t: 'hello',
      v: 2,
      name: 'bob',
    });
    expect(parseClientControl('{"t":"hello","v":1,"name":"bob"}')).toBeNull(); // old protocol refused
    expect(parseClientControl('{"t":"hello","v":2,"name":"bob","token":"x"}')).toBeNull();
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
