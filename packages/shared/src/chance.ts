/**
 * THE ONLY SOURCE OF RANDOMNESS IN THE GAME.
 *
 * Every random element in the product goes through this file and is listed in
 * docs/CHANCE.md. None of them decides a payout; payouts are decided by player
 * actions (who collects which gold, who is alive when their cashout completes).
 *
 * Streams are seeded deterministically from an arena master seed plus a label
 * and a counter, and every derived seed is reported to the caller for logging,
 * so any outcome can be replayed.
 */

/** The documented chance streams. Adding one requires a docs/CHANCE.md entry. */
export const CHANCE_STREAMS = {
  /** Spawn candidate sampling and heading choice. */
  spawn: 'spawn',
  /** Placement of food pellets. Pellets grow length only, never value. */
  pellet: 'pellet',
  /** Tie-break when two equal-size snakes collide head-on. */
  headOnTie: 'headOnTie',
  /** Scatter of gold orbs around the dead snake's body points. */
  orbScatter: 'orbScatter',
  /** Steering noise for practice-arena bots. Bots never appear in paid arenas. */
  botNoise: 'botNoise',
} as const;
export type ChanceStream = (typeof CHANCE_STREAMS)[keyof typeof CHANCE_STREAMS];

function splitmix32(a: number): number {
  a = (a + 0x9e3779b9) | 0;
  let t = a ^ (a >>> 16);
  t = Math.imul(t, 0x21f0aaad);
  t = t ^ (t >>> 15);
  t = Math.imul(t, 0x735a2d97);
  return (t ^ (t >>> 15)) >>> 0;
}

/** FNV-1a over "stream:counter", folded with the master seed. Deterministic u32. */
export function deriveSeed(master: number, stream: ChanceStream, counter: number): number {
  let h = (0x811c9dc5 ^ (master >>> 0)) >>> 0;
  const s = `${stream}:${counter}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return splitmix32(h >>> 0);
}

/** sfc32 PRNG. Small, fast, fully deterministic. */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;
  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.a = splitmix32(this.seed);
    this.b = splitmix32(this.a);
    this.c = splitmix32(this.b);
    this.d = 1;
    for (let i = 0; i < 12; i++) this.nextU32();
  }

  nextU32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Uniform in [0, 1). */
  next(): number {
    return this.nextU32() / 4294967296;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Uniform integer in [0, n). */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  bool(): boolean {
    return (this.nextU32() & 1) === 1;
  }
}

export type SeedLogger = (stream: ChanceStream, counter: number, seed: number) => void;

/** Master-seeded factory that hands out one RNG per decision and reports each seed. */
export class Chance {
  private readonly counters = new Map<ChanceStream, number>();
  constructor(
    readonly masterSeed: number,
    private readonly onSeed: SeedLogger = () => {},
  ) {}

  /** A fresh RNG for one decision (one spawn, one pellet batch, one head-on). */
  stream(stream: ChanceStream): Rng {
    const counter = this.counters.get(stream) ?? 0;
    this.counters.set(stream, counter + 1);
    const seed = deriveSeed(this.masterSeed, stream, counter);
    this.onSeed(stream, counter, seed);
    return new Rng(seed);
  }
}
