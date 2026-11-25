/**
 * One persistent arena. Server-authoritative over position, turn rate, speed,
 * collision, spawn, wall and gold. Clients contribute intent only.
 *
 * Tick order: inputs -> movement -> collisions -> deaths/spill -> pickups ->
 * wall -> orb expiry -> pellet refill -> disconnect timeouts -> snapshots.
 */
import {
  BOOST_BURN_INTERVAL,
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
  encodeSnapshot,
  maxMassForValue,
  splitExact,
  stepSnake,
  type ClientControl,
  type DeathReason,
  type InputMsg,
  type Intent,
  type MotionState,
  type OrbView,
  type PelletView,
  type SnakeView,
  type UsdCents,
} from '@arena/shared';
import type { Logger } from '../logger.js';
import type { Player } from '../net/sessions.js';
import type { GameHost } from './host.js';
import { nullReplay, type ReplaySink } from './replay.js';
import { chooseSpawn, type BodyRef } from './spawn.js';
import { ItemGrid, PointGrid } from './spatial.js';
import { Wall } from './wall.js';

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
}

export interface ArenaOptions {
  id: string;
  seed: number;
  log: Logger;
  replay?: ReplaySink;
  /** Removes a fully gone player from the session table. */
  onPlayerGone?: (p: Player) => void;
}

const COLLIDE_CELL = 96;
const INTEREST_CELL = 512;
const ITEM_CELL = 256;
const PELLET_REFILL_EVERY = 10;
/** Head-to-body contact uses this fraction of the attacker's head radius. */
const HEAD_HIT_FRACTION = 0.4;

export class Arena implements GameHost {
  tickNo = 0;
  readonly wall = new Wall();
  readonly snakes = new Map<number, Snake>();
  private readonly byPlayer = new Map<Player, Snake>();
  private readonly players = new Set<Player>();
  private readonly lastDeath = new Map<Player, { x: number; y: number }>();
  private readonly pellets = new Map<number, Pellet>();
  private readonly orbs = new Map<number, Orb>(); // insertion order == expiry order
  private readonly pelletGrid = new ItemGrid<Pellet>(ITEM_CELL);
  private readonly orbGrid = new ItemGrid<Orb>(ITEM_CELL);
  private readonly bodyGrid = new PointGrid(COLLIDE_CELL);
  private readonly interestGrid = new PointGrid(INTEREST_CELL);
  private readonly chance: Chance;
  private readonly replay: ReplaySink;
  private readonly log: Logger;
  private nextSnakeId = 1;
  private nextItemId = 1;
  private lastTickCost = 0;
  private frozen = false;
  private tickInputs: [number, number, number, number][] = [];

  // Value accounting (play value in phases 1-3).
  private minted = 0n;
  private houseExpired = 0n;
  private refunded = 0n;

  constructor(private readonly opts: ArenaOptions) {
    this.log = opts.log.child({ arena: opts.id });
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
    const sn = this.byPlayer.get(p);
    p.send({
      t: 'roster',
      add: [...this.snakes.values()].map((s) => ({ id: s.id, name: s.player.name })),
      remove: [],
    });
    if (resumed && sn) p.send({ t: 'spawned', snakeId: sn.id });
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
      if (!this.byPlayer.has(p) && !this.frozen) this.spawn(p);
    } else if (m.t === 'telemetry') {
      p.telemetry.lastDivergencePx = m.divergencePx;
      p.telemetry.maxDivergencePx = Math.max(p.telemetry.maxDivergencePx, m.divergencePx);
    }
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
    };
  }

  /**
   * Graceful shutdown: freeze, then end every live snake as a server fault.
   * The stake is refunded in full with no fee (ledger posting arrives in phase 4).
   */
  shutdown(reason: string): number {
    this.frozen = true;
    let n = 0;
    for (const sn of [...this.snakes.values()]) {
      // Phases 1-3 carry play value only. How carried gold above the stake is
      // settled on a server fault is an open money-path question (DECISIONS.md);
      // until settled, the whole carried value is recorded as ended-by-fault.
      this.refunded += sn.value;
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

  spawn(p: Player): Snake {
    const bodies: BodyRef[] = [...this.snakes.values()].map((s) => s.motion);
    const rng = this.chance.stream(CHANCE_STREAMS.spawn);
    const choice = chooseSpawn(
      { wallRadius: this.wall.radius, bodies, lastDeath: this.lastDeath.get(p) ?? null },
      rng,
    );
    const id = this.allocSnakeId();
    const stake = cents(PLAY_VALUE_CENTS);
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
    };
    this.minted += stake;
    this.snakes.set(id, sn);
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
    this.broadcast({ t: 'roster', add: [{ id, name: p.name }], remove: [] });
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
    this.pickups();
    this.wall.update(this.snakes.size);
    this.keepOrbsInside();
    this.expireOrbs();
    if (this.tickNo % PELLET_REFILL_EVERY === 0) this.refillPellets(false);
    this.disconnectTimeouts();
    if (this.tickInputs.length > 0)
      this.replay.write({ k: 'in', tick: this.tickNo, i: this.tickInputs });
    this.sendSnapshots();
    this.lastTickCost = performance.now() - t0;
  }

  private moveSnakes(): void {
    for (const sn of this.snakes.values()) {
      const intent = sn.player.conn
        ? (sn.queue.shift() ?? { ...sn.lastIntent, seq: sn.ackSeq })
        : sn.lastIntent;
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
    this.bodyGrid.clear();
    this.interestGrid.clear();
    if (this.tickNo % 200 === 0) {
      this.bodyGrid.compact();
      this.interestGrid.compact();
    }
    for (const sn of this.snakes.values()) {
      const pts = sn.motion.points;
      const prot = this.isProtected(sn);
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i] as number;
        const y = pts[i + 1] as number;
        if (!prot) this.bodyGrid.insert(x, y, sn.id, i >> 1);
        if ((i >> 1) % 4 === 0) this.interestGrid.insert(x, y, sn.id, i >> 1);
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
    if (killer && this.snakes.has(killer.id)) killer.kills++;
    const carried = sn.value;
    this.spill(sn);
    const head = { x: sn.motion.points[0] as number, y: sn.motion.points[1] as number };
    this.lastDeath.set(sn.player, head);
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
    });
    this.removeSnake(sn);
    this.wall.onPlayerRemoved(this.snakes.size);
  }

  private removeSnake(sn: Snake): void {
    this.snakes.delete(sn.id);
    this.byPlayer.delete(sn.player);
    this.broadcast({ t: 'roster', add: [], remove: [sn.id] });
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
        this.pellets.delete(p.id);
        sn.motion.mass = Math.min(cap, sn.motion.mass + p.mass);
      });
      this.orbGrid.within(hx, hy, reach, (o) => {
        this.orbGrid.remove(o);
        this.orbs.delete(o.id);
        sn.value = cents(sn.value + o.value);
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
      }
    }
  }

  /** Uncollected orbs expire after 5 minutes; their value goes to the house. */
  private expireOrbs(): void {
    for (const o of this.orbs.values()) {
      if (o.expiresAt > this.tickNo) break; // insertion order == expiry order
      this.orbs.delete(o.id);
      this.orbGrid.remove(o);
      this.houseExpired += o.value;
      this.replay.write({ k: 'orbExpired', tick: this.tickNo, orb: o.id, value: o.value });
    }
  }

  private addPellet(x: number, y: number, mass: number): void {
    const [cx, cy] = this.clampInside(x, y);
    const p: Pellet = { id: this.nextItemId++, x: cx, y: cy, mass };
    this.pellets.set(p.id, p);
    this.pelletGrid.add(p);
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
      this.opts.onPlayerGone?.(p);
    }
  }

  // -------------------------------------------------------------- snapshots

  private broadcast(msg: Parameters<Player['send']>[0]): void {
    for (const p of this.players) p.send(msg);
  }

  private sendSnapshots(): void {
    const tickCost = Math.round(this.lastTickCost * 10);
    const sendPellets = this.tickNo % PELLET_SNAPSHOT_EVERY === 0;
    for (const p of this.players) {
      if (!p.conn) continue;
      const own = this.byPlayer.get(p);
      let cx: number;
      let cy: number;
      if (own) {
        cx = own.motion.points[0] as number;
        cy = own.motion.points[1] as number;
      } else {
        const ld = this.lastDeath.get(p) ?? { x: 0, y: 0 };
        cx = ld.x;
        cy = ld.y;
      }
      const ids = new Set<number>();
      if (own) ids.add(own.id);
      const R = INTEREST_RADIUS;
      this.interestGrid.query(cx, cy, R, (owner, index) => {
        if (ids.has(owner)) return;
        const s = this.snakes.get(owner);
        if (!s) return;
        const px = s.motion.points[index * 2] as number;
        const py = s.motion.points[index * 2 + 1] as number;
        if (Math.abs(px - cx) <= R && Math.abs(py - cy) <= R) ids.add(owner);
      });
      const snakes: SnakeView[] = [];
      for (const id of ids) {
        const s = this.snakes.get(id);
        if (!s) continue;
        let flags = 0;
        if (this.isProtected(s)) flags |= SNAKE_FLAG.protected;
        if (s.boosting) flags |= SNAKE_FLAG.boosting;
        if (!s.player.conn) flags |= SNAKE_FLAG.disconnected;
        snakes.push({
          id,
          flags,
          mass: s.motion.mass,
          angle: s.motion.angle,
          valueCents: s.value,
          points: s.motion.points,
        });
      }
      let pellets: PelletView[] | null = null;
      if (sendPellets) {
        const list: PelletView[] = [];
        this.pelletGrid.inBox(cx, cy, R, (pl) => {
          if (list.length < 4000) list.push(pl);
        });
        pellets = list;
      }
      const orbs: OrbView[] = [];
      this.orbGrid.inBox(cx, cy, R, (o) => {
        if (orbs.length < 3000) orbs.push({ id: o.id, x: o.x, y: o.y, valueCents: o.value });
      });
      p.conn.sendBinary(
        encodeSnapshot({
          tick: this.tickNo,
          ackSeq: own?.ackSeq ?? 0,
          selfId: own?.id ?? 0,
          wallRadius: this.wall.radius,
          tickCost,
          snakes,
          pellets,
          orbs,
        }),
      );
    }
  }
}
