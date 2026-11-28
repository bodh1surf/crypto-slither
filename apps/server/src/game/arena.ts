/**
 * One persistent arena. Server-authoritative over position, turn rate, speed,
 * collision, spawn, wall and gold. Clients contribute intent only.
 *
 * Tick order: inputs -> movement -> collisions -> deaths/spill -> pickups ->
 * wall -> orb expiry -> pellet refill -> disconnect timeouts -> snapshots.
 */
import { randomUUID } from 'node:crypto';
import {
  BOOST_BURN_INTERVAL,
  CASHOUT_RECLICK_COOLDOWN_TICKS,
  CASHOUT_TICKS,
  TIERS,
  TICK_HZ,
  BOOST_BURN_MASS,
  CHANCE_STREAMS,
  Chance,
  DISCONNECT_GRACE_TICKS,
  INTEREST_RADIUS,
  MAX_INPUT_QUEUE,
  MAX_ORBS_PER_DEATH,
  ORB_LIFETIME_TICKS,
  ORB_MIN_CENTS,
  PELLET_DENSITY_PER_MPX,
  PELLET_MASS_MAX,
  PELLET_MASS_MIN,
  PELLET_REFILL_PER_TICK,
  PELLET_SNAPSHOT_EVERY,
  PICKUP_RADIUS_BONUS,
  PLAY_VALUE_CENTS,
  SNAKE_FLAG,
  SPAWN_PROTECTION_TICKS,
  START_MASS,
  angleDelta,
  bodyRadiusForMass,
  cents,
  createBody,
  assembleSnapshotChunks,
  ORB_WIRE_BYTES,
  PELLET_WIRE_BYTES,
  writeOrb,
  writePellet,
  encodeSnakeRecord,
  KEYFRAME_EVERY_TICKS,
  ORB_SNAPSHOT_EVERY,
  MINIMAP_DELAY_TICKS,
  encodeMinimap,
  maxMassForValue,
  splitExact,
  stepSnake,
  type CashoutRejectReason,
  type ClientControl,
  type DeathReason,
  type InputMsg,
  type Intent,
  type MotionState,
  type Tier,
  type UsdCents,
  type PracticeDifficulty,
} from '@arena/shared';
import { settleA } from '../money/settleA.js';
import type { Logger } from '../logger.js';
import type { Player } from '../net/sessions.js';
import type { GameHost } from './host.js';
import { playTreasury, type Treasury } from './treasury.js';
import { nullReplay, type ReplaySink } from './replay.js';
import { chooseSpawn, type BodyRef } from './spawn.js';
import { ItemGrid, PointGrid } from './spatial.js';
import { Wall } from './wall.js';
import { WIRE_CELL, WireLayer } from './wireLayer.js';

export interface Snake {
  id: number;
  player: Player;
  motion: MotionState;
  value: UsdCents;
  /** Stake the snake entered with; refunded on server fault. */
  stake: UsdCents;
  spawnTick: number;
  protectedUntil: number;
  queue: Intent[];
  lastIntent: Intent;
  ackSeq: number;
  boosting: boolean;
  boostTicks: number;
  kills: number;
  /** Most this snake has carried during its life (death screen). */
  peak: UsdCents;
  /** Ledger account of a paid snake; null for play-value snakes. */
  accountId: bigint | null;
  /** Active cashout countdown. */
  cashout: { endsAt: number; requested: UsdCents | null; correlationId: string } | null;
  cashoutCooldownUntil: number;
}

interface Pellet {
  id: number;
  x: number;
  y: number;
  mass: number;
}

interface Orb {
  id: number;
  x: number;
  y: number;
  value: UsdCents;
  expiresAt: number;
}

export interface ValueAudit {
  minted: bigint;
  inSnakes: bigint;
  inOrbs: bigint;
  houseExpired: bigint;
  refunded: bigint;
  /** Gross value that left the arena through completed cashouts. */
  cashedOut: bigint;
}

export type SuspicionKind = 'pair_kills';

export interface ArenaOptions {
  id: string;
  seed: number;
  log: Logger;
  replay?: ReplaySink;
  /** Removes a fully gone player from the session table. */
  onPlayerGone?: (p: Player) => void;
  /** Stake tier. Defaults to the $1 tier. */
  tier?: Tier;
  /** Paid arena: entry debits the stake from the account; guests cannot play. */
  paid?: boolean;
  treasury?: Treasury;
  /** A paid snake's life ended (death, full cashout, or server fault): used for XP and stats. */
  onLifeEnded?: (info: {
    accountId: bigint;
    kills: number;
    secondsAlive: number;
    cashedOut: boolean;
  }) => void;
  /** Practice arena: bots only, nothing is paid, cashout countdown pays nothing. */
  practice?: boolean;
  /** Practice only: shown to the player so the difficulty is never hidden. */
  practiceDifficulty?: PracticeDifficulty;
  /** Statistical flags for human review (collusion etc.). */
  onSuspicious?: (kind: SuspicionKind, details: Record<string, unknown>) => void;
  /**
   * Persist arena state now (synchronously). Called right after a paid entry spawns and
   * right before cashouts are journaled, so a crash restore never refunds value that a
   * later journaled cashout already paid, and never misses a stake that entered after the
   * last periodic save.
   */
  saveState?: () => void;
}

/** Practice wall contracts 12% slower than paid (spec: within 10–15% of the paid rate). */
const PRACTICE_WALL_RATE = 0.88;

/** Same pair of accounts killing each other this many times in a UTC day raises a flag. */
const PAIR_KILL_FLAG = 10;

/** Signed-in players are keyed `acct:<id>`; guests have random tokens. */
export function accountIdOf(p: Player): bigint | null {
  const m = /^acct:(\d+)$/.exec(p.accountKey);
  return m ? BigInt(m[1] as string) : null;
}

/** Snapshot buffers are fully overwritten, so skip zero-filling them. */
const allocSnapshot = (n: number): Uint8Array => Buffer.allocUnsafe(n);
const COLLIDE_CELL = 96;
const CELL_OFFSET = 32768;
const cellKeyOf = (cx: number, cy: number): number =>
  (cx + CELL_OFFSET) * 65536 + (cy + CELL_OFFSET);
const INTEREST_CELL = 512;
const ITEM_CELL = 256;
const PELLET_REFILL_EVERY = 10;
/** Head-to-body contact uses this fraction of the attacker's head radius. */
const HEAD_HIT_FRACTION = 0.4;

export class Arena implements GameHost {
  tickNo = 0;
  readonly wall: Wall;
  readonly snakes = new Map<number, Snake>();
  private readonly byPlayer = new Map<Player, Snake>();
  private readonly players = new Set<Player>();
  private readonly lastDeath = new Map<Player, { x: number; y: number }>();
  /** Dead players' last killer (snake id), and who they are spectating (snake id). */
  private readonly killedBy = new Map<Player, number>();
  private readonly spectating = new Map<Player, number>();
  private readonly pellets = new Map<number, Pellet>();
  private readonly orbs = new Map<number, Orb>(); // insertion order == expiry order
  private readonly pelletGrid = new ItemGrid<Pellet>(ITEM_CELL);
  private readonly orbGrid = new ItemGrid<Orb>(ITEM_CELL);
  private readonly bodyGrid = new PointGrid(COLLIDE_CELL);
  /** Pre-encoded pellet/orb bytes per coarse cell, for snapshots. */
  private readonly pelletWire = new WireLayer<Pellet>(PELLET_WIRE_BYTES, writePellet);
  private readonly orbWire = new WireLayer<Orb>(ORB_WIRE_BYTES, (dv, o, orb) =>
    writeOrb(dv, o, { x: orb.x, y: orb.y, valueCents: orb.value }),
  );
  /** Per-tick dedupe stamps indexed by snake id (cheaper than a Set per player). */
  private readonly seenStamp = new Uint32Array(0x10000);
  private readonly deltaStamp = new Uint32Array(0x10000);
  private readonly keyStamp = new Uint32Array(0x10000);
  private readonly deltaCache: (Uint8Array | undefined)[] = new Array<Uint8Array | undefined>(
    0x10000,
  );
  private readonly keyCache: (Uint8Array | undefined)[] = new Array<Uint8Array | undefined>(
    0x10000,
  );
  private readonly byIdArray: (Snake | undefined)[] = new Array<Snake | undefined>(0x10000);
  private stamp = 0;
  /** Snake ids present in each coarse cell this tick (interest management). */
  private readonly cellSnakes = new Map<number, Set<number>>();
  private readonly interestGrid = new PointGrid(INTEREST_CELL);
  private readonly chance: Chance;
  private readonly replay: ReplaySink;
  private readonly log: Logger;
  private nextSnakeId = 1;
  private nextItemId = 1;
  private lastTickCost = 0;
  private frozen = false;
  private tickInputs: [number, number, number, number][] = [];
  private readonly pendingEntries = new Set<Player>();
  private readonly spawnedSinceGrid: Snake[] = [];
  private readonly pairKills = new Map<string, number>();
  private pairDay = '';
  readonly tier: Tier;
  readonly practice: boolean;
  readonly paid: boolean;
  private readonly treasury: Treasury;

  // Value accounting: everything that entered the arena is in a snake, an orb,
  // or has left through expiry, a fault refund, or a cashout.
  private minted = 0n;
  private houseExpired = 0n;
  private refunded = 0n;
  private cashedOut = 0n;

  constructor(private readonly opts: ArenaOptions) {
    this.log = opts.log.child({ arena: opts.id });
    this.practice = opts.practice === true;
    this.wall = new Wall(0, this.practice ? PRACTICE_WALL_RATE : 1);
    this.tier = opts.tier ?? TIERS.usd1;
    this.paid = opts.paid ?? false;
    this.treasury = opts.treasury ?? playTreasury;
    this.replay = opts.replay ?? nullReplay;
    this.chance = new Chance(opts.seed, (stream, counter, seed) => {
      this.replay.write({ k: 'seed', tick: this.tickNo, stream, counter, seed });
      if (stream !== CHANCE_STREAMS.pellet)
        this.log.debug({ stream, counter, seed }, 'chance seed');
    });
    this.log.info({ masterSeed: opts.seed }, 'arena created');
    this.replay.write({ k: 'arena', id: opts.id, masterSeed: opts.seed, at: Date.now() });
    this.refillPellets(true);
  }

  // ------------------------------------------------------------------ host

  join(p: Player, resumed: boolean): void {
    this.players.add(p);
    this.known.delete(p); // a (re)connected client has no bodies yet: keyframes for everything
    const sn = this.byPlayer.get(p);
    // Names travel with snake keyframes; there is no roster broadcast to everyone.
    p.send({
      t: 'arena',
      tier: this.tier.id,
      paid: this.paid,
      practice: this.practice,
      stakeCents: this.tier.stake.toString(),
      ...(this.opts.practiceDifficulty ? { difficulty: this.opts.practiceDifficulty } : {}),
    });
    if (resumed && sn) {
      p.send({ t: 'spawned', snakeId: sn.id });
      if (sn.cashout) {
        p.send({
          t: 'cashoutStarted',
          endsAtTick: sn.cashout.endsAt,
          amountCents: sn.cashout.requested?.toString() ?? null,
        });
      }
    }
  }

  disconnected(p: Player): void {
    // Snake continues on its last heading until the grace period ends.
    const sn = this.byPlayer.get(p);
    if (sn) {
      sn.queue.length = 0;
      sn.lastIntent = { seq: sn.lastIntent.seq, angle: sn.motion.angle, boost: false };
    }
  }

  input(p: Player, m: InputMsg): void {
    const sn = this.byPlayer.get(p);
    p.telemetry.inputs++;
    if (!sn) return;
    if (
      m.seq <= sn.ackSeq ||
      (sn.queue.length > 0 && m.seq <= (sn.queue[sn.queue.length - 1] as Intent).seq)
    ) {
      p.telemetry.malformed++; // stale or replayed seq
      return;
    }
    sn.queue.push({ seq: m.seq, angle: m.angle, boost: m.boost });
    if (sn.queue.length > MAX_INPUT_QUEUE) {
      sn.queue.shift(); // more than one input per tick cannot buy extra movement
      p.telemetry.droppedInputs++;
    }
  }

  control(p: Player, m: ClientControl): void {
    if (m.t === 'respawn') {
      if (this.byPlayer.has(p) || this.frozen || this.pendingEntries.has(p)) return;
      if (!this.paid) {
        this.spawn(p);
        return;
      }
      this.requestPaidEntry(p);
    } else if (m.t === 'cashout') {
      this.startCashout(p);
    } else if (m.t === 'cashoutCancel') {
      const sn = this.byPlayer.get(p);
      if (sn?.cashout) {
        sn.cashout = null;
        sn.cashoutCooldownUntil = this.tickNo + CASHOUT_RECLICK_COOLDOWN_TICKS;
        p.send({ t: 'cashoutCancelled', cooldownUntilTick: sn.cashoutCooldownUntil });
      }
    } else if (m.t === 'spectate') {
      if (this.byPlayer.has(p)) return; // only while dead
      this.spectate(p, this.killedBy.get(p));
    } else if (m.t === 'telemetry') {
      p.telemetry.lastDivergencePx = m.divergencePx;
      p.telemetry.maxDivergencePx = Math.max(p.telemetry.maxDivergencePx, m.divergencePx);
    }
  }

  // ---------------------------------------------------------- paid entry

  private requestPaidEntry(p: Player): void {
    const accountId = accountIdOf(p);
    if (accountId === null) {
      p.send({ t: 'entryRejected', reason: 'sign_in_required' });
      return;
    }
    const correlationId = randomUUID();
    this.pendingEntries.add(p);
    void this.treasury.enter(accountId, this.tier.stake, correlationId).then((res) => {
      this.pendingEntries.delete(p);
      if (!res.ok) {
        p.send({ t: 'entryRejected', reason: res.reason });
        return;
      }
      if (this.frozen || this.byPlayer.has(p) || !this.players.has(p)) {
        // The stake is in play but we cannot spawn: give it straight back, no fee.
        this.recordFaultRefund(accountId, this.tier.stake, 0, correlationId);
        p.send({ t: 'refunded', cents: this.tier.stake.toString(), reason: 'server_fault' });
        return;
      }
      const sn = this.spawn(p, this.tier.stake, accountId);
      this.opts.saveState?.();
      this.log.info(
        {
          correlationId,
          snake: sn.id,
          accountId: accountId.toString(),
          stake: this.tier.stake.toString(),
        },
        'paid entry',
      );
    });
  }

  // ------------------------------------------------------------- cashout

  private startCashout(p: Player): void {
    const sn = this.byPlayer.get(p);
    const reject = (reason: CashoutRejectReason): void => p.send({ t: 'cashoutRejected', reason });
    if (!sn) return reject('not_alive');
    if (p.isBot) return reject('unpaid_arena'); // bots never cash out
    if (sn.cashout) return reject('already');
    if (this.tickNo < sn.cashoutCooldownUntil) return reject('cooldown');
    const requested = null as UsdCents | null; // full cashout only
    // Validate now so the player learns immediately; the amount is fixed at completion.
    const check = settleA({
      carried: sn.value,
      requested,
      rakeBps: this.tier.rakeBps,
      rakeCap: this.tier.rakeCap,
    });
    if (!check.ok) return reject(check.reason);
    sn.cashout = { endsAt: this.tickNo + CASHOUT_TICKS, requested, correlationId: randomUUID() };
    p.send({
      t: 'cashoutStarted',
      endsAtTick: sn.cashout.endsAt,
      amountCents: requested?.toString() ?? null,
    });
  }

  /** Runs after collisions: a snake must be alive when its countdown reaches zero. */
  private completeCashouts(): void {
    let saved = false;
    for (const sn of [...this.snakes.values()]) {
      const co = sn.cashout;
      if (!co || this.tickNo < co.endsAt) continue;
      sn.cashout = null;
      const res = settleA({
        carried: sn.value,
        requested: co.requested,
        rakeBps: this.tier.rakeBps,
        rakeCap: this.tier.rakeCap,
      });
      if (!res.ok) {
        sn.player.send({ t: 'cashoutRejected', reason: res.reason });
        continue;
      }
      if (sn.accountId !== null) {
        // State first (snakes still hold their pre-cashout value), then the journal:
        // a crash restore subtracts every cashout journaled after the saved state.
        if (!saved) {
          this.opts.saveState?.();
          saved = true;
        }
        // Journaled (fsync) before the value leaves the snake.
        this.treasury.record({
          kind: 'cashout',
          key: `cashout:${co.correlationId}`,
          correlationId: co.correlationId,
          accountId: sn.accountId.toString(),
          gross: res.gross.toString(),
          rake: res.rake.toString(),
          net: res.net.toString(),
          tick: this.tickNo,
          snakeId: sn.id,
        });
      }
      this.cashedOut += res.gross;
      sn.value = res.remaining;
      this.replay.write({
        k: 'cashout',
        tick: this.tickNo,
        snake: sn.id,
        gross: res.gross,
        rake: res.rake,
        net: res.net,
        remaining: res.remaining,
      });
      this.log.info(
        {
          correlationId: co.correlationId,
          snake: sn.id,
          gross: res.gross.toString(),
          rake: res.rake.toString(),
          net: res.net.toString(),
          remaining: res.remaining.toString(),
        },
        'cashout completed',
      );
      sn.player.send({
        t: 'cashedOut',
        grossCents: res.gross.toString(),
        rakeCents: res.rake.toString(),
        netCents: res.net.toString(),
        remainingCents: res.remaining.toString(),
      });
      if (res.remaining === 0n) {
        if (!sn.player.isBot) this.humanCashouts++;
        this.lifeEnded(sn, true);
        // Leaves the arena: no death, no spill.
        this.removeSnake(sn);
        this.wall.onPlayerRemoved(this.snakes.size);
      } else {
        const cap = maxMassForValue(sn.value);
        if (sn.motion.mass > cap) sn.motion.mass = cap;
      }
    }
  }

  private recordFaultRefund(
    accountId: bigint,
    amount: UsdCents,
    snakeId: number,
    correlationId: string,
  ): void {
    this.treasury.record({
      kind: 'fault_refund',
      key: `fault:${correlationId}`,
      correlationId,
      accountId: accountId.toString(),
      amount: amount.toString(),
      tick: this.tickNo,
      snakeId,
    });
  }

  stats(): Record<string, number> {
    return {
      tick: this.tickNo,
      alive: this.snakes.size,
      players: this.players.size,
      pellets: this.pellets.size,
      orbs: this.orbs.size,
      wallRadius: Math.round(this.wall.radius),
      tickMs: this.lastTickCost,
      /** Average snakes per snapshot last tick (interest management health). */
      avgVisible: this.lastAvgVisible,
      cashoutRatePct: this.humanEntries
        ? Math.round((1000 * this.humanCashouts) / this.humanEntries) / 10
        : 0,
    };
  }

  audit(): ValueAudit {
    let inSnakes = 0n;
    for (const s of this.snakes.values()) inSnakes += s.value;
    let inOrbs = 0n;
    for (const o of this.orbs.values()) inOrbs += o.value;
    return {
      minted: this.minted,
      inSnakes,
      inOrbs,
      houseExpired: this.houseExpired,
      refunded: this.refunded,
      cashedOut: this.cashedOut,
    };
  }

  // ------------------------------------------------------- bot queries
  // Read-only views for server-side practice bots.

  /** Nearest gold orb (preferred) or pellet within r of (x, y). */
  foodNear(x: number, y: number, r: number): { x: number; y: number; gold: boolean } | null {
    let best: { x: number; y: number; gold: boolean } | null = null;
    let bd = Infinity;
    this.orbGrid.within(x, y, r, (o) => {
      const d = Math.hypot(o.x - x, o.y - y) * 0.5; // gold counts as twice as close
      if (d < bd) {
        bd = d;
        best = { x: o.x, y: o.y, gold: true };
      }
    });
    this.pelletGrid.within(x, y, Math.min(r, 400), (p) => {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) {
        bd = d;
        best = { x: p.x, y: p.y, gold: false };
      }
    });
    return best;
  }

  /** Closest other-snake body point in front of `sn` within `dist`, with which side it is on. */
  dangerAhead(sn: Snake, dist: number): { d: number; side: number } | null {
    const hx = sn.motion.points[0] as number;
    const hy = sn.motion.points[1] as number;
    const ca = Math.cos(sn.motion.angle);
    const sa = Math.sin(sn.motion.angle);
    let best: { d: number; side: number } | null = null;
    this.bodyGrid.query(hx + ca * dist * 0.5, hy + sa * dist * 0.5, dist, (owner, index) => {
      if (owner === sn.id) return;
      const o = this.snakes.get(owner);
      if (!o) return;
      const dx = (o.motion.points[index * 2] as number) - hx;
      const dy = (o.motion.points[index * 2 + 1] as number) - hy;
      const along = dx * ca + dy * sa;
      if (along <= 0 || along > dist) return;
      const across = -dx * sa + dy * ca;
      if (Math.abs(across) > 60 + bodyRadiusForMass(o.motion.mass)) return;
      if (!best || along < best.d) best = { d: along, side: Math.sign(across) || 1 };
    });
    return best;
  }

  snakeOf(p: Player): Snake | undefined {
    return this.byPlayer.get(p);
  }

  playerCount(): number {
    return this.players.size;
  }

  // ------------------------------------------------------- top ten

  /** Once a second: the ten richest snakes to everyone, with each player's own rank. */
  private sendTop(): void {
    if (this.players.size === 0) return;
    const ranked = [...this.snakes.values()].sort((a, b) =>
      a.value === b.value ? a.id - b.id : a.value > b.value ? -1 : 1,
    );
    const rows = ranked
      .slice(0, 10)
      .map((s) => ({ name: s.player.name, valueCents: s.value.toString() }));
    const rankOf = new Map(ranked.map((s, i) => [s.id, i + 1]));
    for (const p of this.players) {
      const own = this.byPlayer.get(p);
      p.send({
        t: 'top',
        rows,
        rank: own ? (rankOf.get(own.id) ?? null) : null,
        of: ranked.length,
      });
    }
  }

  // ------------------------------------------------------------- minimap

  private readonly minimapFrames: { tick: number; bytes: Uint8Array }[] = [];

  /**
   * Record a frame every 10 ticks; broadcast the one MINIMAP_DELAY_TICKS old once a second.
   * Heads only, with a crown on the highest carried value: never values, never live positions.
   */
  private minimap(): void {
    if (this.tickNo % 10 === 0) {
      const heads: number[] = [];
      let crown = -1;
      let best = 0n;
      let i = 0;
      for (const s of this.snakes.values()) {
        heads.push(s.motion.points[0] as number, s.motion.points[1] as number);
        if (s.value > best) {
          best = s.value;
          crown = i;
        }
        i++;
      }
      this.minimapFrames.push({
        tick: this.tickNo,
        bytes: encodeMinimap(this.wall.radius, heads, crown),
      });
      while (
        this.minimapFrames.length > 0 &&
        (this.minimapFrames[0] as { tick: number }).tick < this.tickNo - MINIMAP_DELAY_TICKS - 20
      ) {
        this.minimapFrames.shift();
      }
    }
    if (this.tickNo % 20 !== 0) return;
    const frame = this.minimapFrames.find((f) => f.tick >= this.tickNo - MINIMAP_DELAY_TICKS);
    if (!frame || frame.tick > this.tickNo - MINIMAP_DELAY_TICKS + 10) return; // not delayed enough yet
    for (const p of this.players) p.conn?.sendBinary(frame.bytes);
  }

  /**
   * Point a dead player's view at `preferId` if that snake is alive, else at the snake
   * carrying the most. Tells the player who they are watching (0 = nobody).
   */
  private spectate(p: Player, preferId: number | undefined): Snake | undefined {
    let target = preferId !== undefined ? this.snakes.get(preferId) : undefined;
    if (!target) {
      for (const s of this.snakes.values()) if (!target || s.value > target.value) target = s;
    }
    if (target) this.spectating.set(p, target.id);
    else this.spectating.delete(p);
    p.send({ t: 'spectating', snakeId: target?.id ?? 0, name: target?.player.name ?? null });
    return target;
  }

  /** End a practice arena silently (play value only; nothing to refund). */
  dispose(): void {
    this.frozen = true;
    this.snakes.clear();
    this.byPlayer.clear();
    this.players.clear();
  }

  /** Stop sending this player snapshots (they moved to a practice arena). Only when not alive here. */
  detachPlayer(p: Player): boolean {
    if (this.byPlayer.has(p) || this.pendingEntries.has(p)) return false;
    this.players.delete(p);
    this.known.delete(p);
    this.slots.delete(p);
    return true;
  }

  pendingEntryCount(): number {
    return this.pendingEntries.size;
  }

  /** Value in the arena that the ledger's in_play liability should match. */
  valueInPlay(): bigint {
    const a = this.audit();
    return a.inSnakes + a.inOrbs;
  }

  /**
   * Graceful shutdown: freeze, then end every live snake as a server fault.
   * The player is credited everything the snake carried, with no fee
   * (owner decision, DECISIONS.md). Orbs on the ground stay in play and are
   * persisted by the caller so they can be restored on restart.
   */
  shutdown(reason: string): number {
    this.frozen = true;
    let n = 0;
    for (const sn of [...this.snakes.values()]) {
      if (sn.accountId !== null && sn.value > 0n) {
        this.recordFaultRefund(sn.accountId, sn.value, sn.id, randomUUID());
        sn.player.send({ t: 'refunded', cents: sn.value.toString(), reason: 'server_fault' });
      }
      this.refunded += sn.value;
      this.lifeEnded(sn, false);
      this.log.info(
        {
          snake: sn.id,
          account: sn.player.accountKey.slice(0, 8),
          stake: sn.stake,
          carried: sn.value,
          reason,
        },
        'server-fault end',
      );
      this.replay.write({
        k: 'refund',
        tick: this.tickNo,
        snake: sn.id,
        stake: sn.stake,
        carried: sn.value,
        reason,
      });
      sn.player.send({ t: 'kicked', reason: 'shutdown' });
      this.removeSnake(sn);
      n++;
    }
    return n;
  }

  // ------------------------------------------------------------------ spawn

  spawn(
    p: Player,
    stakeIn: UsdCents = cents(PLAY_VALUE_CENTS),
    accountId: bigint | null = null,
  ): Snake {
    this.spectating.delete(p);
    const bodies: BodyRef[] = [...this.snakes.values()].map((s) => s.motion);
    const rng = this.chance.stream(CHANCE_STREAMS.spawn);
    const choice = chooseSpawn(
      {
        wallRadius: this.wall.radius,
        bodies,
        lastDeath: this.lastDeath.get(p) ?? null,
        // Grid-backed: only bodies that can matter to a candidate are examined.
        near: (x, y, r) => {
          const found = new Map<number, BodyRef>();
          this.interestGrid.query(x, y, r + 32, (owner) => {
            if (found.has(owner)) return;
            const s = this.snakes.get(owner);
            if (s) found.set(owner, s.motion);
          });
          // Snakes spawned since the grid was last rebuilt are not in it yet.
          for (const s of this.spawnedSinceGrid) found.set(s.id, s.motion);
          return [...found.values()];
        },
      },
      rng,
    );
    const id = this.allocSnakeId();
    const stake = stakeIn;
    const sn: Snake = {
      id,
      player: p,
      motion: {
        angle: choice.angle,
        points: createBody(choice.x, choice.y, choice.angle, START_MASS),
        mass: START_MASS,
      },
      value: stake,
      stake,
      spawnTick: this.tickNo,
      protectedUntil: this.tickNo + SPAWN_PROTECTION_TICKS,
      queue: [],
      lastIntent: { seq: 0, angle: choice.angle, boost: false },
      ackSeq: 0,
      boosting: false,
      boostTicks: 0,
      kills: 0,
      peak: stake,
      accountId,
      cashout: null,
      cashoutCooldownUntil: 0,
    };
    this.minted += stake;
    if (!p.isBot) this.humanEntries++;
    this.snakes.set(id, sn);
    this.spawnedSinceGrid.push(sn);
    this.byPlayer.set(p, sn);
    this.log.info(
      {
        snake: id,
        x: Math.round(choice.x),
        y: Math.round(choice.y),
        seed: rng.seed,
        fallback: choice.fallback,
      },
      'spawn',
    );
    this.replay.write({
      k: 'spawn',
      tick: this.tickNo,
      snake: id,
      x: choice.x,
      y: choice.y,
      angle: choice.angle,
      seed: rng.seed,
    });
    p.send({ t: 'spawned', snakeId: id });
    return sn;
  }

  private allocSnakeId(): number {
    for (;;) {
      const id = this.nextSnakeId;
      this.nextSnakeId = this.nextSnakeId >= 0xfffe ? 1 : this.nextSnakeId + 1;
      if (!this.snakes.has(id)) return id;
    }
  }

  isProtected(sn: Snake): boolean {
    return this.tickNo < sn.protectedUntil;
  }

  // ------------------------------------------------------------------- tick

  tick(): void {
    if (this.frozen) return;
    const t0 = performance.now();
    this.tickNo++;
    this.tickInputs = [];
    this.moveSnakes();
    this.rebuildGrids();
    this.resolveCollisions();
    this.completeCashouts();
    this.pickups();
    this.wall.update(this.snakes.size);
    this.keepOrbsInside();
    this.expireOrbs();
    if (this.tickNo % PELLET_REFILL_EVERY === 0) this.refillPellets(false);
    this.disconnectTimeouts();
    if (this.tickInputs.length > 0)
      this.replay.write({ k: 'in', tick: this.tickNo, i: this.tickInputs });
    this.sendSnapshots();
    this.minimap();
    if (this.tickNo % TICK_HZ === 0) this.sendTop();
    this.lastTickCost = performance.now() - t0;
  }

  private moveSnakes(): void {
    for (const sn of this.snakes.values()) {
      // A disconnected snake stops where it is and can be killed (removed after the grace period).
      if (!sn.player.conn) continue;
      const intent = sn.queue.shift() ?? { ...sn.lastIntent, seq: sn.ackSeq };
      if (intent.seq > sn.ackSeq) sn.ackSeq = intent.seq;
      const prevAngle = sn.motion.angle;
      const res = stepSnake(sn.motion, intent);
      sn.lastIntent = intent;
      this.tickInputs.push([sn.id, intent.seq, intent.angle, intent.boost ? 1 : 0]);

      const tel = sn.player.telemetry;
      if (res.turnClamped) tel.turnClamps++;
      tel.maxAngleDelta = Math.max(
        tel.maxAngleDelta,
        Math.abs(angleDelta(prevAngle, sn.motion.angle)),
      );

      sn.boosting = res.boosted;
      if (res.boosted) {
        tel.boostTicks++;
        sn.boostTicks++;
        if (this.isProtected(sn)) sn.protectedUntil = this.tickNo; // boosting ends protection early
        if (sn.boostTicks % BOOST_BURN_INTERVAL === 0) {
          // Boost burns length, never value: the burnt mass drops as a pellet at the tail.
          sn.motion.mass -= BOOST_BURN_MASS;
          const n = sn.motion.points.length;
          this.addPellet(
            sn.motion.points[n - 2] as number,
            sn.motion.points[n - 1] as number,
            BOOST_BURN_MASS,
          );
        }
      }
      const cap = maxMassForValue(sn.value);
      if (sn.motion.mass > cap) sn.motion.mass = cap;
    }
  }

  private rebuildGrids(): void {
    this.spawnedSinceGrid.length = 0;
    this.bodyGrid.clear();
    this.interestGrid.clear();
    for (const set of this.cellSnakes.values()) set.clear();
    if (this.tickNo % 200 === 0) {
      this.bodyGrid.compact();
      this.interestGrid.compact();
      for (const [k, set] of this.cellSnakes) if (set.size === 0) this.cellSnakes.delete(k);
    }
    for (const sn of this.snakes.values()) {
      const pts = sn.motion.points;
      const prot = this.isProtected(sn);
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i] as number;
        const y = pts[i + 1] as number;
        if (!prot) this.bodyGrid.insert(x, y, sn.id, i >> 1);
        if ((i >> 1) % 4 === 0) {
          this.interestGrid.insert(x, y, sn.id, i >> 1);
          const k = cellKeyOf(Math.floor(x / WIRE_CELL), Math.floor(y / WIRE_CELL));
          let set = this.cellSnakes.get(k);
          if (!set) {
            set = new Set();
            this.cellSnakes.set(k, set);
          }
          set.add(sn.id);
        }
      }
    }
  }

  private resolveCollisions(): void {
    const deaths = new Map<Snake, { reason: DeathReason; killer: Snake | null }>();
    const headOnDone = new Set<string>();

    for (const sn of this.snakes.values()) {
      if (this.isProtected(sn)) continue; // intangible, wall-immune
      const hx = sn.motion.points[0] as number;
      const hy = sn.motion.points[1] as number;
      const r = bodyRadiusForMass(sn.motion.mass);

      if (Math.hypot(hx, hy) + r > this.wall.radius) {
        deaths.set(sn, { reason: 'wall', killer: null });
        continue;
      }

      const hit: { by: Snake | null; dist: number } = { by: null, dist: Infinity };
      this.bodyGrid.query(hx, hy, r + 40, (owner, index) => {
        if (owner === sn.id) return; // own body never kills
        const other = this.snakes.get(owner);
        if (!other) return;
        const px = other.motion.points[index * 2] as number;
        const py = other.motion.points[index * 2 + 1] as number;
        const ro = bodyRadiusForMass(other.motion.mass);
        const d = Math.hypot(px - hx, py - hy);
        if (index === 0) {
          // Head-to-head contact: resolve once per pair.
          if (d < r + ro) {
            const k = sn.id < other.id ? `${sn.id}:${other.id}` : `${other.id}:${sn.id}`;
            if (!headOnDone.has(k)) {
              headOnDone.add(k);
              this.resolveHeadOn(sn, other, deaths);
            }
          }
          return;
        }
        if (d < ro + r * HEAD_HIT_FRACTION && d < hit.dist) {
          hit.dist = d;
          hit.by = other;
        }
      });
      if (hit.by && !deaths.has(sn)) deaths.set(sn, { reason: 'body', killer: hit.by });
    }

    for (const [sn, d] of deaths) this.kill(sn, d.reason, d.killer);
  }

  /** Larger snake (by mass) survives and is credited; equal mass is a logged seeded draw. */
  private resolveHeadOn(
    a: Snake,
    b: Snake,
    deaths: Map<Snake, { reason: DeathReason; killer: Snake | null }>,
  ): void {
    let loser: Snake;
    let winner: Snake;
    if (a.motion.mass !== b.motion.mass) {
      [winner, loser] = a.motion.mass > b.motion.mass ? [a, b] : [b, a];
    } else {
      const rng = this.chance.stream(CHANCE_STREAMS.headOnTie);
      const [lo, hi] = a.id < b.id ? [a, b] : [b, a];
      [winner, loser] = rng.bool() ? [lo, hi] : [hi, lo];
      this.log.info(
        { a: a.id, b: b.id, seed: rng.seed, winner: winner.id },
        'head-on tie resolved',
      );
      this.replay.write({
        k: 'headOnTie',
        tick: this.tickNo,
        a: a.id,
        b: b.id,
        seed: rng.seed,
        winner: winner.id,
      });
    }
    if (!deaths.has(loser)) deaths.set(loser, { reason: 'headOn', killer: winner });
  }

  private kill(sn: Snake, reason: DeathReason, killer: Snake | null): void {
    if (killer && this.snakes.has(killer.id)) {
      killer.kills++;
      this.countPairKill(killer, sn);
    }
    const carried = sn.value;
    this.spill(sn);
    this.lifeEnded(sn, false);
    const head = { x: sn.motion.points[0] as number, y: sn.motion.points[1] as number };
    this.lastDeath.set(sn.player, head);
    if (killer) this.killedBy.set(sn.player, killer.id);
    else this.killedBy.delete(sn.player);
    this.replay.write({
      k: 'death',
      tick: this.tickNo,
      snake: sn.id,
      reason,
      killer: killer?.id ?? null,
      value: carried,
    });
    sn.player.send({
      t: 'died',
      reason,
      killer: killer ? killer.player.name : null,
      valueCents: carried.toString(),
      secondsAlive: Math.floor((this.tickNo - sn.spawnTick) / TICK_HZ),
      kills: sn.kills,
      peakCents: (sn.peak > carried ? sn.peak : carried).toString(),
    });
    if (killer) {
      const msg = {
        t: 'kill',
        killer: killer.player.name,
        victim: sn.player.name,
        valueCents: carried.toString(),
      } as const;
      for (const p of this.players) p.send(msg);
    }
    this.removeSnake(sn);
    this.wall.onPlayerRemoved(this.snakes.size);
  }

  /** Repeated kills between the same two accounts are a collusion signal (flag only; humans review). */
  private lifeEnded(sn: Snake, cashedOut: boolean): void {
    if (sn.accountId === null || this.practice) return;
    this.opts.onLifeEnded?.({
      accountId: sn.accountId,
      kills: sn.kills,
      secondsAlive: (this.tickNo - sn.spawnTick) / TICK_HZ,
      cashedOut,
    });
  }

  private countPairKill(killer: Snake, victim: Snake): void {
    if (killer.accountId === null || victim.accountId === null) return;
    const day = new Date().toISOString().slice(0, 10);
    if (day !== this.pairDay) {
      this.pairDay = day;
      this.pairKills.clear();
    }
    const [a, b] =
      killer.accountId < victim.accountId
        ? [killer.accountId, victim.accountId]
        : [victim.accountId, killer.accountId];
    const k = `${a.toString()}:${b.toString()}`;
    const n = (this.pairKills.get(k) ?? 0) + 1;
    this.pairKills.set(k, n);
    if (n === PAIR_KILL_FLAG)
      this.opts.onSuspicious?.('pair_kills', {
        accounts: [a.toString(), b.toString()],
        kills: n,
        day,
      });
  }

  private removeSnake(sn: Snake): void {
    this.snakes.delete(sn.id);
    this.byPlayer.delete(sn.player);
  }

  /** Death spills the snake's entire value as orbs along its body. Integer-exact. */
  private spill(sn: Snake): void {
    if (sn.value <= 0n) return;
    const pts = sn.motion.points;
    const nPts = pts.length >> 1;
    let n = sn.value / ORB_MIN_CENTS;
    if (n > BigInt(MAX_ORBS_PER_DEATH)) n = BigInt(MAX_ORBS_PER_DEATH);
    if (n > BigInt(nPts)) n = BigInt(nPts);
    if (n < 1n) n = 1n;
    const parts = splitExact(sn.value, n);
    const rng = this.chance.stream(CHANCE_STREAMS.orbScatter);
    const step = nPts / parts.length;
    const r = bodyRadiusForMass(sn.motion.mass);
    for (let i = 0; i < parts.length; i++) {
      const idx = Math.min(nPts - 1, Math.floor(i * step));
      const a = rng.range(-Math.PI, Math.PI);
      const d = rng.range(0, r);
      let x = (pts[idx * 2] as number) + Math.cos(a) * d;
      let y = (pts[idx * 2 + 1] as number) + Math.sin(a) * d;
      [x, y] = this.clampInside(x, y);
      const orb: Orb = {
        id: this.nextItemId++,
        x,
        y,
        value: parts[i] as UsdCents,
        expiresAt: this.tickNo + ORB_LIFETIME_TICKS,
      };
      this.orbs.set(orb.id, orb);
      this.orbGrid.add(orb);
      this.orbWire.add(orb);
    }
    sn.value = cents(0n);
  }

  private clampInside(x: number, y: number, margin = 30): [number, number] {
    const d = Math.hypot(x, y);
    const max = this.wall.radius - margin;
    if (d <= max || d === 0) return [x, y];
    return [(x / d) * max, (y / d) * max];
  }

  private pickups(): void {
    for (const sn of this.snakes.values()) {
      const hx = sn.motion.points[0] as number;
      const hy = sn.motion.points[1] as number;
      const reach = bodyRadiusForMass(sn.motion.mass) + PICKUP_RADIUS_BONUS;
      const cap = maxMassForValue(sn.value);
      this.pelletGrid.within(hx, hy, reach, (p) => {
        this.pelletGrid.remove(p);
        this.pelletWire.remove(p);
        this.pellets.delete(p.id);
        sn.motion.mass = Math.min(cap, sn.motion.mass + p.mass);
      });
      this.orbGrid.within(hx, hy, reach, (o) => {
        this.orbGrid.remove(o);
        this.orbWire.remove(o);
        this.orbs.delete(o.id);
        sn.value = cents(sn.value + o.value);
        if (sn.value > sn.peak) sn.peak = sn.value;
      });
    }
  }

  /** Gold never ends up outside the wall: when it contracts, orbs are pulled inward. */
  private keepOrbsInside(): void {
    const max = this.wall.radius - 30;
    for (const o of this.orbs.values()) {
      if (o.x * o.x + o.y * o.y > max * max) {
        const [x, y] = this.clampInside(o.x, o.y);
        this.orbGrid.move(o, x, y);
        this.orbWire.update(o);
      }
    }
  }

  /** Uncollected orbs expire after 5 minutes; their value goes to the house. */
  private expireOrbs(): void {
    let total = 0n;
    const ids: number[] = [];
    for (const o of this.orbs.values()) {
      if (o.expiresAt > this.tickNo) break; // insertion order == expiry order
      this.orbs.delete(o.id);
      this.orbGrid.remove(o);
      this.orbWire.remove(o);
      total += o.value;
      ids.push(o.id);
      this.replay.write({ k: 'orbExpired', tick: this.tickNo, orb: o.id, value: o.value });
    }
    if (total === 0n) return;
    this.houseExpired += total;
    if (this.paid) {
      const correlationId = randomUUID();
      this.treasury.record({
        kind: 'orb_expired',
        key: `expired:${correlationId}`,
        correlationId,
        amount: total.toString(),
        tick: this.tickNo,
        orbIds: ids,
      });
    }
  }

  // ------------------------------------------------- persistence of gold

  /** Gold on the ground, for persisting across a restart (value stays in play). */
  exportOrbs(): { id: number; x: number; y: number; valueCents: string; ticksLeft: number }[] {
    return [...this.orbs.values()].map((o) => ({
      id: o.id,
      x: o.x,
      y: o.y,
      valueCents: o.value.toString(),
      ticksLeft: Math.max(1, o.expiresAt - this.tickNo),
    }));
  }

  /** Put persisted gold back. Expiry order is preserved by sorting on time left. */
  restoreOrbs(list: { x: number; y: number; valueCents: string; ticksLeft: number }[]): bigint {
    let total = 0n;
    for (const r of [...list].sort((a, b) => a.ticksLeft - b.ticksLeft)) {
      const value = cents(BigInt(r.valueCents));
      if (value <= 0n) continue;
      const [x, y] = this.clampInside(r.x, r.y);
      const orb: Orb = { id: this.nextItemId++, x, y, value, expiresAt: this.tickNo + r.ticksLeft };
      this.orbs.set(orb.id, orb);
      this.orbGrid.add(orb);
      this.orbWire.add(orb);
      total += value;
    }
    this.minted += total;
    return total;
  }

  private addPellet(x: number, y: number, mass: number): void {
    const [cx, cy] = this.clampInside(x, y);
    const p: Pellet = { id: this.nextItemId++, x: cx, y: cy, mass };
    this.pellets.set(p.id, p);
    this.pelletGrid.add(p);
    this.pelletWire.add(p);
  }

  private refillPellets(initial: boolean): void {
    const r = this.wall.radius;
    const target = Math.floor(((Math.PI * r * r) / 1e6) * PELLET_DENSITY_PER_MPX);
    // Remove pellets the wall has swallowed.
    const max2 = r * r;
    for (const p of this.pellets.values()) {
      if (p.x * p.x + p.y * p.y > max2) {
        this.pellets.delete(p.id);
        this.pelletGrid.remove(p);
        this.pelletWire.remove(p);
      }
    }
    const missing = target - this.pellets.size;
    if (missing <= 0) return;
    const n = initial ? missing : Math.min(missing, PELLET_REFILL_PER_TICK * PELLET_REFILL_EVERY);
    const rng = this.chance.stream(CHANCE_STREAMS.pellet);
    for (let i = 0; i < n; i++) {
      const d = Math.sqrt(rng.next()) * (r - 20);
      const a = rng.range(-Math.PI, Math.PI);
      this.addPellet(
        Math.cos(a) * d,
        Math.sin(a) * d,
        PELLET_MASS_MIN + rng.int(PELLET_MASS_MAX - PELLET_MASS_MIN + 1),
      );
    }
  }

  private disconnectTimeouts(): void {
    for (const p of this.players) {
      if (p.conn || p.disconnectedAtTick === null) continue;
      if (this.tickNo - p.disconnectedAtTick < DISCONNECT_GRACE_TICKS) continue;
      const sn = this.byPlayer.get(p);
      if (sn) this.kill(sn, 'disconnect', null);
      this.players.delete(p);
      this.lastDeath.delete(p);
      this.killedBy.delete(p);
      this.spectating.delete(p);
      this.known.delete(p);
      this.slots.delete(p);
      this.opts.onPlayerGone?.(p);
    }
  }

  // -------------------------------------------------------------- snapshots

  /** Per player: snakes the client already has a body for (id -> spawn tick, last keyframe tick). */
  private readonly known = new Map<Player, Map<number, { spawnTick: number; lastKey: number }>>();
  /** Per player: a slot that staggers pellet/orb resends across ticks (no every-3rd-tick spikes). */
  private readonly slots = new Map<Player, number>();
  private nextSlot = 0;
  private lastAvgVisible = 0;
  /** Human entries and completed full cashouts (cashout-rate comparison, practice vs paid). */
  private humanEntries = 0;
  private humanCashouts = 0;

  private flagsOf(s: Snake): number {
    let flags = 0;
    if (this.isProtected(s)) flags |= SNAKE_FLAG.protected;
    if (s.boosting) flags |= SNAKE_FLAG.boosting;
    // Only players within interest range receive this, so only nearby players see the ring.
    if (s.cashout) flags |= SNAKE_FLAG.cashingOut;
    if (!s.player.conn) flags |= SNAKE_FLAG.disconnected;
    return flags;
  }

  private sendSnapshots(): void {
    const tickCost = Math.round(this.lastTickCost * 10);
    const R = INTEREST_RADIUS;
    // Each snake is encoded at most twice per tick (head-only and keyframe), however many
    // players see it. Flat arrays indexed by snake id, valid when the stamp matches this tick.
    const tick = this.tickNo;
    const record = (sn: Snake, key: boolean): Uint8Array => {
      const stamps = key ? this.keyStamp : this.deltaStamp;
      const cache = key ? this.keyCache : this.deltaCache;
      if (stamps[sn.id] === tick) return cache[sn.id] as Uint8Array;
      const r = encodeSnakeRecord(
        {
          id: sn.id,
          flags: this.flagsOf(sn),
          mass: sn.motion.mass,
          angle: sn.motion.angle,
          valueCents: sn.value,
          points: sn.motion.points,
          name: sn.player.name,
          skin: sn.player.skin,
        },
        key,
      );
      cache[sn.id] = r;
      stamps[sn.id] = tick;
      return r;
    };
    const byId = this.byIdArray;
    byId.fill(undefined);
    for (const sn of this.snakes.values()) byId[sn.id] = sn;
    const ids: number[] = [];

    let visibleTotal = 0;
    let sent = 0;
    for (const p of this.players) {
      if (!p.conn) continue;
      let known = this.known.get(p);
      if (!known) {
        known = new Map();
        this.known.set(p, known);
      }
      let slot = this.slots.get(p);
      if (slot === undefined) {
        slot = this.nextSlot++;
        this.slots.set(p, slot);
      }
      const own = this.byPlayer.get(p);
      let cx: number;
      let cy: number;
      if (own) {
        cx = own.motion.points[0] as number;
        cy = own.motion.points[1] as number;
      } else {
        let watched = this.spectating.has(p)
          ? this.snakes.get(this.spectating.get(p) ?? 0)
          : undefined;
        if (this.spectating.has(p) && !watched) watched = this.spectate(p, undefined); // target gone
        const ld = this.lastDeath.get(p) ?? { x: 0, y: 0 };
        cx = watched ? (watched.motion.points[0] as number) : ld.x;
        cy = watched ? (watched.motion.points[1] as number) : ld.y;
      }
      ids.length = 0;
      const st = ++this.stamp;
      if (own) {
        ids.push(own.id);
        this.seenStamp[own.id] = st;
      }
      // Cell-aligned interest box: union of the snake sets of the overlapping cells.
      const x0 = Math.floor((cx - R) / WIRE_CELL);
      const x1 = Math.floor((cx + R) / WIRE_CELL);
      const y0 = Math.floor((cy - R) / WIRE_CELL);
      const y1 = Math.floor((cy + R) / WIRE_CELL);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const set = this.cellSnakes.get(cellKeyOf(gx, gy));
          if (!set) continue;
          for (const id of set) {
            if (this.seenStamp[id] === st) continue;
            this.seenStamp[id] = st;
            ids.push(id);
          }
        }
      }
      visibleTotal += ids.length;
      sent++;
      const records: Uint8Array[] = [];
      for (const id of ids) {
        const s = byId[id];
        if (!s) continue;
        const k = known.get(id);
        let needKey: boolean;
        if (!k) {
          known.set(id, { spawnTick: s.spawnTick, lastKey: tick });
          needKey = true;
        } else if (k.spawnTick !== s.spawnTick || tick - k.lastKey >= KEYFRAME_EVERY_TICKS) {
          k.spawnTick = s.spawnTick;
          k.lastKey = tick;
          needKey = true;
        } else {
          needKey = false;
        }
        records.push(record(s, needKey));
      }
      // Forget snakes that left view so they get a keyframe when they come back.
      for (const id of known.keys()) if (this.seenStamp[id] !== st) known.delete(id);

      const pellets =
        (this.tickNo + slot) % PELLET_SNAPSHOT_EVERY === 0
          ? this.pelletWire.chunksInBox(cx, cy, R, 4000)
          : null;
      const orbs =
        (this.tickNo + slot) % ORB_SNAPSHOT_EVERY === 0
          ? this.orbWire.chunksInBox(cx, cy, R, 4000)
          : null;
      p.conn.sendBinary(
        assembleSnapshotChunks(
          {
            tick: this.tickNo,
            ackSeq: own?.ackSeq ?? 0,
            selfId: own?.id ?? 0,
            wallRadius: this.wall.radius,
            tickCost,
          },
          records,
          pellets,
          orbs,
          allocSnapshot,
        ),
      );
    }
    this.lastAvgVisible = sent ? Math.round((visibleTotal / sent) * 10) / 10 : 0;
  }
}
