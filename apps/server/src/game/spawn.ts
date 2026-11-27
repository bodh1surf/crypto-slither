/**
 * Server-side spawn selection. A pure function: same context + same seed gives
 * the same result, and the seed is logged by the caller.
 *
 * Rules (spec section 4):
 *  - Sample 25-30 candidates at least 15% of the radius in from the wall.
 *  - Score by distance to the nearest body point of any snake; below 250px the
 *    score is zero. Candidates in a head's forward charge lane are penalised.
 *  - Never within SPAWN_LAST_DEATH_EXCLUSION of the player's own last death.
 *  - Choose a heading by casting 1.5-2 s of travel: never toward the wall,
 *    never within 30 degrees of a body, never head-on at a larger snake, and
 *    bias inward when the arena is tight.
 *  - Fallback: if nothing qualifies, the highest-clearance point.
 */
import {
  BOOST_MULTIPLIER,
  SPAWN_BODY_ANGLE_MIN,
  SPAWN_CANDIDATES_MAX,
  SPAWN_CANDIDATES_MIN,
  SPAWN_LAST_DEATH_EXCLUSION,
  SPAWN_LOOKAHEAD_TICKS_MAX,
  SPAWN_LOOKAHEAD_TICKS_MIN,
  SPAWN_MIN_CLEARANCE,
  SPAWN_WALL_MARGIN_FRACTION,
  SPEED_PER_TICK,
  START_MASS,
  WALL_BASE_RADIUS,
  type Rng,
} from '@arena/shared';

export interface BodyRef {
  points: ArrayLike<number>;
  angle: number;
  mass: number;
}

export interface SpawnContext {
  wallRadius: number;
  bodies: readonly BodyRef[];
  lastDeath: { x: number; y: number } | null;
  /** Mass the new snake spawns with (for the head-on rule). */
  spawnMass?: number;
  /**
   * Bodies with any point within r of (x, y). The arena backs this with its
   * spatial grid; without it, every body is considered (tests, tiny arenas).
   */
  near?: (x: number, y: number, r: number) => readonly BodyRef[];
}

/** Nothing farther than this can affect any spawn rule (head-on closing distance is the largest). */
const NEAR_RADIUS = 1400;
/** Clearance beyond this scores the same; keeps the search local. */
const CLEARANCE_CAP = 1200;

function nearBodies(ctx: SpawnContext, x: number, y: number): readonly BodyRef[] {
  return ctx.near ? ctx.near(x, y, NEAR_RADIUS) : ctx.bodies;
}

export interface SpawnChoice {
  x: number;
  y: number;
  angle: number;
  clearance: number;
  fallback: boolean;
}

/** Forward charge lane: 2 s of boosted travel, this wide either side of the heading. */
const LANE_LENGTH = SPEED_PER_TICK * BOOST_MULTIPLIER * 40;
const LANE_HALF_WIDTH = 150;
const LANE_PENALTY = 0.25;
/** Headings tried per candidate. */
const HEADINGS = 24;
/** A cast path must stay this far inside the wall. */
const PATH_WALL_MARGIN = 120;
/** Below this radius the arena counts as tight and headings bias inward strongly. */
const TIGHT_RADIUS = WALL_BASE_RADIUS * 1.6;

interface Candidate {
  x: number;
  y: number;
  clearance: number;
  score: number;
}

function nearestBodyDistance(x: number, y: number, bodies: readonly BodyRef[]): number {
  let best = Infinity;
  for (const b of bodies) {
    const p = b.points;
    for (let k = 0; k < p.length; k += 2) {
      const dx = (p[k] as number) - x;
      const dy = (p[k + 1] as number) - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) best = d2;
    }
  }
  return Math.sqrt(best);
}

/** True if (x, y) lies in any head's forward charge lane. */
export function inChargeLane(x: number, y: number, bodies: readonly BodyRef[]): boolean {
  for (const b of bodies) {
    const hx = b.points[0] as number;
    const hy = b.points[1] as number;
    const dx = x - hx;
    const dy = y - hy;
    const along = dx * Math.cos(b.angle) + dy * Math.sin(b.angle);
    if (along < 0 || along > LANE_LENGTH) continue;
    const perp = Math.abs(-dx * Math.sin(b.angle) + dy * Math.cos(b.angle));
    if (perp <= LANE_HALF_WIDTH) return true;
  }
  return false;
}

/** Angle between direction `a` and the vector (vx, vy), in [0, PI]. */
function angleTo(a: number, vx: number, vy: number): number {
  const len = Math.hypot(vx, vy);
  if (len === 0) return 0;
  const dot = (Math.cos(a) * vx + Math.sin(a) * vy) / len;
  return Math.acos(Math.max(-1, Math.min(1, dot)));
}

export interface HeadingCheck {
  ok: boolean;
  reason?: 'wall' | 'body' | 'headOn';
}

/** Validate one heading from (x, y) against the heading rules. Exported for tests. */
export function checkHeading(
  x: number,
  y: number,
  angle: number,
  castTicks: number,
  ctx: SpawnContext,
): HeadingCheck {
  const cast = castTicks * SPEED_PER_TICK;
  // Never face the wall: the whole cast path must stay well inside it.
  const ex = x + Math.cos(angle) * cast;
  const ey = y + Math.sin(angle) * cast;
  if (Math.hypot(ex, ey) > ctx.wallRadius - PATH_WALL_MARGIN) return { ok: false, reason: 'wall' };

  const myMass = ctx.spawnMass ?? START_MASS;
  for (const b of ctx.bodies) {
    const p = b.points;
    // Never within 30 degrees of a body point that lies within the cast distance.
    for (let k = 0; k < p.length; k += 2) {
      const vx = (p[k] as number) - x;
      const vy = (p[k + 1] as number) - y;
      if (vx * vx + vy * vy > cast * cast) continue;
      if (angleTo(angle, vx, vy) < SPAWN_BODY_ANGLE_MIN) return { ok: false, reason: 'body' };
    }
    // Never head-on at a larger snake: its head in front of us and pointing back at us.
    if (b.mass > myMass) {
      const vx = (p[0] as number) - x;
      const vy = (p[1] as number) - y;
      const closing = cast * (1 + BOOST_MULTIPLIER);
      if (
        vx * vx + vy * vy <= closing * closing &&
        angleTo(angle, vx, vy) < SPAWN_BODY_ANGLE_MIN * 2 &&
        angleTo(b.angle, -vx, -vy) < Math.PI / 2
      ) {
        return { ok: false, reason: 'headOn' };
      }
    }
  }
  return { ok: true };
}

function chooseHeading(
  c: Candidate,
  castTicks: number,
  ctx: SpawnContext,
  rng: Rng,
): number | null {
  const tight = ctx.wallRadius < TIGHT_RADIUS;
  const inward = Math.atan2(-c.y, -c.x);
  const radial = Math.hypot(c.x, c.y) / ctx.wallRadius;
  const offset = rng.range(0, (Math.PI * 2) / HEADINGS);
  const local = nearBodies(ctx, c.x, c.y);
  const localCtx: SpawnContext = { ...ctx, bodies: local };
  let best: number | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i < HEADINGS; i++) {
    const a = offset + (i * Math.PI * 2) / HEADINGS - Math.PI;
    if (!checkHeading(c.x, c.y, a, castTicks, localCtx).ok) continue;
    // Prefer open space ahead; bias toward the centre, strongly when tight.
    const ahead = nearestBodyDistance(
      c.x + Math.cos(a) * castTicks * SPEED_PER_TICK * 0.5,
      c.y + Math.sin(a) * castTicks * SPEED_PER_TICK * 0.5,
      local,
    );
    const inwardDot = Math.cos(a - inward); // 1 = straight at the centre
    const bias = (tight ? 600 : 150) * radial;
    const score = Math.min(ahead, CLEARANCE_CAP) + inwardDot * bias + rng.next(); // rng breaks exact ties
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}

export function chooseSpawn(ctx: SpawnContext, rng: Rng): SpawnChoice {
  const n = SPAWN_CANDIDATES_MIN + rng.int(SPAWN_CANDIDATES_MAX - SPAWN_CANDIDATES_MIN + 1);
  const castTicks =
    SPAWN_LOOKAHEAD_TICKS_MIN + rng.int(SPAWN_LOOKAHEAD_TICKS_MAX - SPAWN_LOOKAHEAD_TICKS_MIN + 1);
  const maxR = ctx.wallRadius * (1 - SPAWN_WALL_MARGIN_FRACTION);
  const excl2 = SPAWN_LAST_DEATH_EXCLUSION * SPAWN_LAST_DEATH_EXCLUSION;

  const cands: Candidate[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.sqrt(rng.next()) * maxR; // uniform over the disc
    const a = rng.range(-Math.PI, Math.PI);
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (ctx.lastDeath) {
      const dx = x - ctx.lastDeath.x;
      const dy = y - ctx.lastDeath.y;
      if (dx * dx + dy * dy < excl2) continue; // never reuse the player's own death spot
    }
    const local = nearBodies(ctx, x, y);
    const clearance = Math.min(nearestBodyDistance(x, y, local), CLEARANCE_CAP * 4);
    let score = clearance < SPAWN_MIN_CLEARANCE ? 0 : Math.min(clearance, CLEARANCE_CAP);
    if (score > 0 && inChargeLane(x, y, local)) score *= LANE_PENALTY;
    cands.push({ x, y, clearance, score });
  }

  // Best qualifying candidate that also has a valid heading.
  const ranked = cands.filter((c) => c.score > 0).sort((p, q) => q.score - p.score);
  for (const c of ranked) {
    const angle = chooseHeading(c, castTicks, ctx, rng);
    if (angle !== null) return { x: c.x, y: c.y, angle, clearance: c.clearance, fallback: false };
  }

  // Fallback: highest-clearance point, heading toward the centre.
  let best = cands.reduce<Candidate | null>(
    (m, c) => (!m || c.clearance > m.clearance ? c : m),
    null,
  );
  if (!best) {
    // Every sample hit the death exclusion (vanishingly unlikely): use the mirrored point.
    const ld = ctx.lastDeath ?? { x: 0, y: 0 };
    const x = -ld.x * 0.5;
    const y = -ld.y * 0.5;
    best = { x, y, clearance: nearestBodyDistance(x, y, nearBodies(ctx, x, y)), score: 0 };
  }
  const angle =
    best.x === 0 && best.y === 0 ? rng.range(-Math.PI, Math.PI) : Math.atan2(-best.y, -best.x);
  return { x: best.x, y: best.y, angle, clearance: best.clearance, fallback: true };
}
