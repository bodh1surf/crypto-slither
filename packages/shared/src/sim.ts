/**
 * Deterministic snake motion. Run by the server (authoritative) and by the
 * client (prediction of its own snake). Fixed timestep: one call = one tick.
 * Nothing in here reads a clock.
 */
import {
  BOOST_MULTIPLIER,
  MAX_TURN_PER_TICK,
  MIN_BOOST_MASS,
  SEGMENT_SPACING,
  SPEED_PER_TICK,
  segmentCountForMass,
} from './constants.js';

export interface MotionState {
  /** Current heading in radians, normalised to (-PI, PI]. */
  angle: number;
  /** Flat [x0, y0, x1, y1, ...]; index 0 is the head. */
  points: number[];
  /** Integer mass; determines segment count. */
  mass: number;
}

export interface Intent {
  seq: number;
  /** Desired absolute heading in radians. */
  angle: number;
  boost: boolean;
}

const TWO_PI = Math.PI * 2;

export function normalizeAngle(a: number): number {
  let r = a % TWO_PI;
  if (r <= -Math.PI) r += TWO_PI;
  else if (r > Math.PI) r -= TWO_PI;
  return r;
}

/** Signed smallest difference target - current, in (-PI, PI]. */
export function angleDelta(current: number, target: number): number {
  return normalizeAngle(target - current);
}

/** Rotate current toward target by at most maxTurn. Returns the new heading. */
export function clampTurn(current: number, target: number, maxTurn: number): number {
  const d = angleDelta(current, target);
  if (d > maxTurn) return normalizeAngle(current + maxTurn);
  if (d < -maxTurn) return normalizeAngle(current - maxTurn);
  return normalizeAngle(target);
}

export function canBoost(mass: number): boolean {
  return mass > MIN_BOOST_MASS;
}

export function speedPerTick(boosting: boolean): number {
  return boosting ? SPEED_PER_TICK * BOOST_MULTIPLIER : SPEED_PER_TICK;
}

/** Create a straight body of the right length behind (x, y) facing `angle`. */
export function createBody(x: number, y: number, angle: number, mass: number): number[] {
  const n = segmentCountForMass(mass);
  const pts: number[] = new Array<number>(n * 2);
  const bx = -Math.cos(angle) * SEGMENT_SPACING;
  const by = -Math.sin(angle) * SEGMENT_SPACING;
  for (let i = 0; i < n; i++) {
    pts[i * 2] = x + bx * i;
    pts[i * 2 + 1] = y + by * i;
  }
  return pts;
}

export interface StepResult {
  boosted: boolean;
  /** True if the requested turn exceeded the cap and was clamped. */
  turnClamped: boolean;
}

/**
 * Advance one tick. Mutates `s`. Turn rate and speed are capped here, so a
 * client can never move faster or turn tighter than this allows.
 */
export function stepSnake(s: MotionState, intent: Intent): StepResult {
  const target = Number.isFinite(intent.angle) ? intent.angle : s.angle;
  const requested = Math.abs(angleDelta(s.angle, target));
  s.angle = clampTurn(s.angle, target, MAX_TURN_PER_TICK);
  const boosted = intent.boost && canBoost(s.mass);
  const v = speedPerTick(boosted);

  const hx = (s.points[0] ?? 0) + Math.cos(s.angle) * v;
  const hy = (s.points[1] ?? 0) + Math.sin(s.angle) * v;
  followChain(s.points, hx, hy);

  resizeBody(s);
  return { boosted, turnClamped: requested > MAX_TURN_PER_TICK + 1e-9 };
}

/**
 * Move the head to (hx, hy) and pull the body after it (follow-the-leader).
 * The server runs this inside stepSnake; clients run the same function to
 * rebuild remote bodies from head-only snapshot updates, so both agree.
 */
export function followChain(pts: number[], hx: number, hy: number): void {
  pts[0] = hx;
  pts[1] = hy;
  const n = pts.length >> 1;
  for (let i = 1; i < n; i++) {
    const px = pts[(i - 1) * 2] as number;
    const py = pts[(i - 1) * 2 + 1] as number;
    const cx = pts[i * 2] as number;
    const cy = pts[i * 2 + 1] as number;
    const dx = cx - px;
    const dy = cy - py;
    const d = Math.hypot(dx, dy);
    if (d > SEGMENT_SPACING) {
      const k = SEGMENT_SPACING / d;
      pts[i * 2] = px + dx * k;
      pts[i * 2 + 1] = py + dy * k;
    }
  }
}

/** Grow (duplicate tail) or shrink (truncate) to match mass. */
export function resizeBody(s: MotionState): void {
  const want = segmentCountForMass(s.mass);
  let have = s.points.length >> 1;
  if (have > want) {
    s.points.length = want * 2;
    return;
  }
  const tx = s.points[(have - 1) * 2] ?? 0;
  const ty = s.points[(have - 1) * 2 + 1] ?? 0;
  while (have < want) {
    s.points.push(tx, ty);
    have++;
  }
}

export function cloneMotion(s: MotionState): MotionState {
  return { angle: s.angle, points: s.points.slice(), mass: s.mass };
}
