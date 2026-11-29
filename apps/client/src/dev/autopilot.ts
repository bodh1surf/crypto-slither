/**
 * DEVELOPMENT ONLY: a simple autopilot for recording practice-mode footage
 * (marketing clips). It steers towards gold and food, away from the wall and from
 * other snakes' bodies. The server stays authoritative: this only picks the steering
 * angle the client would send anyway.
 */
import type { OrbView, PelletView, SnakeView } from '@arena/shared';

export interface DevView {
  alive: boolean;
  x: number;
  y: number;
  heading: number;
  mass: number;
  wallRadius: number;
  pellets: readonly PelletView[];
  orbs: readonly OrbView[];
  others: readonly SnakeView[];
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class Autopilot {
  /** risk > 0: once the snake is big, it cares less about other snakes (for "fail" clips). */
  constructor(private readonly risk = 0) {}
  private angle = 0;
  /** Whether the last steer() wants a boost (short bursts, only when nothing is close). */
  boost = false;
  /** How many other snakes were within 600 px at the last steer() (used to find action in clips). */
  near = 0;
  private boostUntil = 0;
  private nextBoostAt = 0;

  /** The angle to steer at this tick. `now` is milliseconds (performance.now()). */
  steer(v: DevView, now = performance.now()): number {
    let fx = 0;
    let fy = 0;
    // Pull: gold is worth more than food; nearer things pull harder.
    const pull = (x: number, y: number, weight: number): void => {
      const dx = x - v.x;
      const dy = y - v.y;
      const d = Math.hypot(dx, dy);
      if (d < 1 || d > 900) return;
      // Things behind us pull less, so the snake doesn't spin on the spot.
      const ahead = Math.cos(wrap(Math.atan2(dy, dx) - v.heading));
      const k = (weight * (0.6 + 0.4 * ahead)) / (d * d);
      fx += dx * k;
      fy += dy * k;
    };
    for (const o of v.orbs) pull(o.x, o.y, 40 + Math.min(80, Number(o.valueCents)));
    for (const p of v.pellets) pull(p.x, p.y, 1 + p.mass);
    // Risky mode, once big: try to cut off the nearest snake by aiming just ahead of its head.
    if (this.risk > 0 && v.mass > 150) {
      let best: SnakeView | null = null;
      let bestD = 700;
      for (const s of v.others) {
        const d = Math.hypot((s.points[0] ?? 0) - v.x, (s.points[1] ?? 0) - v.y);
        if (d < bestD) {
          bestD = d;
          best = s;
        }
      }
      if (best) {
        const ax = (best.points[0] ?? 0) + Math.cos(best.angle) * 140;
        const ay = (best.points[1] ?? 0) + Math.sin(best.angle) * 140;
        pull(ax, ay, 900 * this.risk);
      }
    }
    const pullLen = Math.hypot(fx, fy) || 1;
    fx /= pullLen;
    fy /= pullLen;

    // Push: other snakes' bodies close by, strongest straight ahead.
    let px = 0;
    let py = 0;
    const reach = 140 + Math.sqrt(v.mass) * 6;
    let threat = false;
    this.near = 0;
    for (const s of v.others) {
      const hx = (s.points[0] ?? 0) - v.x;
      const hy = (s.points[1] ?? 0) - v.y;
      if (Math.hypot(hx, hy) < 600) this.near++;
      const pts = s.points;
      for (let i = 0; i + 1 < pts.length; i += 4) {
        const dx = (pts[i] as number) - v.x;
        const dy = (pts[i + 1] as number) - v.y;
        const d = Math.hypot(dx, dy);
        if (d > reach || d < 1) continue;
        const ahead = Math.max(0, Math.cos(wrap(Math.atan2(dy, dx) - v.heading)));
        const k = ((reach - d) / reach) * (0.4 + ahead);
        if (d < reach * 0.8) threat = true;
        px -= (dx / d) * k;
        py -= (dy / d) * k;
      }
    }
    // Push: the wall, from 420 px before it.
    const r = Math.hypot(v.x, v.y);
    if (v.wallRadius > 0 && r > v.wallRadius - 420) {
      const k = 4 * (1 - Math.max(0, v.wallRadius - r) / 420);
      px -= (v.x / r) * k;
      py -= (v.y / r) * k;
    }
    // A greedy big snake: avoidance fades once it is past mass 150.
    const care = this.risk > 0 && v.mass > 150 ? Math.max(0.15, 1 - this.risk * 0.85) : 1;
    const tx = fx + px * 3 * care;
    const ty = fy + py * 3 * care;
    const want = Math.hypot(tx, ty) > 0.01 ? Math.atan2(ty, tx) : v.heading;
    // Ease towards the wanted angle so turns look human rather than twitchy.
    this.angle = wrap(this.angle + wrap(want - this.angle) * 0.35);
    // Boost for under a second every ~7 s when nothing is close and the snake can spare length.
    const nearWall = v.wallRadius > 0 && r > v.wallRadius - 700;
    if (now >= this.nextBoostAt && !threat && !nearWall && v.mass > 40) {
      this.boostUntil = now + 800;
      this.nextBoostAt = now + 7000;
    }
    this.boost = now < this.boostUntil && !threat && !nearWall;
    return this.angle;
  }
}
