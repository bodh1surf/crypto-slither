/**
 * Remote entities are rendered INTERP_DELAY_MS behind the newest snapshot,
 * interpolated between the two snapshots that bracket the render time.
 * Snapshot times come from the server tick, mapped to local time with a
 * jitter-tolerant offset estimate.
 */
import { INTERP_DELAY_MS, TICK_MS, type SnakeView } from '@arena/shared';

/** A snapshot after body reconstruction: what interpolation and rendering need. */
export interface Frame {
  tick: number;
  wallRadius: number;
  snakes: SnakeView[];
}

interface Timed {
  t: number; // server time in ms (tick * TICK_MS)
  snap: Frame;
}

export class Interpolator {
  private buf: Timed[] = [];
  /** serverTime - localTime, tracked toward the earliest arrival. */
  private offset: number | null = null;

  push(snap: Frame, localNow: number): void {
    const t = snap.tick * TICK_MS;
    const off = t - localNow;
    // Take the largest offset seen (least-delayed packet), relaxing slowly so drift is followed.
    this.offset = this.offset === null ? off : Math.max(off, this.offset - 0.02 * TICK_MS);
    this.buf.push({ t, snap });
    if (this.buf.length > 40) this.buf.shift();
  }

  get latest(): Frame | null {
    return this.buf.at(-1)?.snap ?? null;
  }

  /** Remote snakes at render time, interpolated. */
  snakesAt(localNow: number): SnakeView[] {
    if (this.buf.length === 0 || this.offset === null) return [];
    const rt = localNow + this.offset - INTERP_DELAY_MS;
    let i = this.buf.length - 1;
    while (i > 0 && (this.buf[i - 1] as Timed).t > rt) i--;
    const b = this.buf[i] as Timed;
    const a = i > 0 ? (this.buf[i - 1] as Timed) : b;
    if (a === b || b.t <= rt) return b.snap.snakes;
    const alpha = Math.min(1, Math.max(0, (rt - a.t) / (b.t - a.t)));
    const prevById = new Map(a.snap.snakes.map((s) => [s.id, s]));
    return b.snap.snakes.map((s) => {
      const p = prevById.get(s.id);
      if (!p) return s;
      const n = Math.min(p.points.length, s.points.length);
      const pts = new Float32Array(s.points.length);
      for (let k = 0; k < s.points.length; k++) {
        const to = s.points[k] as number;
        pts[k] = k < n ? (p.points[k] as number) + (to - (p.points[k] as number)) * alpha : to;
      }
      return { ...s, points: pts };
    });
  }

  clear(): void {
    this.buf = [];
    this.offset = null;
  }
}
