/**
 * Phase 2 placeholder spawn: best clearance of a few candidates, facing the
 * centre. Phase 3 replaces this with the full spawn algorithm.
 */
import type { Rng } from '@arena/shared';

export interface BodyRef {
  points: ArrayLike<number>;
  angle: number;
  mass: number;
}

export interface SpawnContext {
  wallRadius: number;
  bodies: readonly BodyRef[];
  lastDeath: { x: number; y: number } | null;
}

export interface SpawnChoice {
  x: number;
  y: number;
  angle: number;
  clearance: number;
  fallback: boolean;
}

export function chooseSpawn(ctx: SpawnContext, rng: Rng): SpawnChoice {
  let best: SpawnChoice | null = null;
  for (let i = 0; i < 25; i++) {
    const r = Math.sqrt(rng.next()) * ctx.wallRadius * 0.85;
    const a = rng.range(-Math.PI, Math.PI);
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    let clearance = Infinity;
    for (const b of ctx.bodies) {
      for (let k = 0; k < b.points.length; k += 2) {
        const d = Math.hypot((b.points[k] as number) - x, (b.points[k + 1] as number) - y);
        if (d < clearance) clearance = d;
      }
    }
    if (!best || clearance > best.clearance)
      best = { x, y, angle: Math.atan2(-y, -x), clearance, fallback: false };
  }
  return best as SpawnChoice;
}
