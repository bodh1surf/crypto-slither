/**
 * Client-side body reconstruction for protocol v2 delta snapshots.
 * Keyframes replace a body outright; head-only records move the head and run
 * the same followChain()/resizeBody() the server's stepSnake uses.
 */
import { followChain, type MotionState } from './sim.js';
import type { SnakeView, SnakeWire } from './protocol.js';

/** Grow (duplicate tail) or shrink to exactly n points, like the server's resizeBody. */
function resizeTo(pts: number[], n: number): void {
  let have = pts.length >> 1;
  if (have > n) {
    pts.length = n * 2;
    return;
  }
  const tx = pts[(have - 1) * 2] ?? 0;
  const ty = pts[(have - 1) * 2 + 1] ?? 0;
  while (have < n) {
    pts.push(tx, ty);
    have++;
  }
}

export class BodyTracker {
  private readonly bodies = new Map<number, MotionState>();
  private readonly names = new Map<number, string>();
  private readonly skins = new Map<number, number>();

  /** Rebuild full views for every snake in a snapshot. Snakes not present are forgotten. */
  apply(wires: readonly SnakeWire[], only?: number): SnakeView[] {
    const seen = new Set<number>();
    const out: SnakeView[] = [];
    for (const w of wires) {
      if (only !== undefined && w.id !== only) continue;
      seen.add(w.id);
      let b = this.bodies.get(w.id);
      if (w.points) {
        b = { angle: w.angle, mass: w.mass, points: Array.from(w.points) };
        this.bodies.set(w.id, b);
        if (w.name !== null) this.names.set(w.id, w.name);
        if (w.skin !== null) this.skins.set(w.id, w.skin);
      } else if (b) {
        b.angle = w.angle;
        b.mass = w.mass;
        // Same order as the server's stepSnake: follow, then resize (to its exact count).
        followChain(b.points, w.headX, w.headY);
        resizeTo(b.points, w.segments);
      } else {
        // Head-only for an unknown snake cannot happen on an ordered stream; skip until its keyframe.
        continue;
      }
      out.push({
        id: w.id,
        flags: w.flags,
        mass: w.mass,
        angle: w.angle,
        valueCents: w.valueCents,
        points: b.points.slice(),
        name: this.names.get(w.id) ?? '',
        skin: this.skins.get(w.id) ?? 0,
      });
    }
    for (const id of this.bodies.keys()) {
      if (!seen.has(id)) {
        this.bodies.delete(id);
        this.names.delete(id);
        this.skins.delete(id);
      }
    }
    return out;
  }

  clear(): void {
    this.bodies.clear();
    this.names.clear();
    this.skins.clear();
  }
}
