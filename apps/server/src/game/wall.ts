/**
 * Circular lethal wall. Server-computed; clients only render the radius they
 * are sent.
 *
 * The target radius depends on how many players are alive:
 *   target = clamp(BASE + PER_SQRT * sqrt(alive), MIN, MAX)
 * It grows smoothly over WALL_GROW_TICKS when players join, and contracts
 * over WALL_CONTRACT_TICKS (about 4 s) after any death or cashout. The rate is
 * fixed when the target changes, so a contraction always takes its full
 * duration from the moment of the triggering event.
 */
import {
  WALL_BASE_RADIUS,
  WALL_CONTRACT_TICKS,
  WALL_GROW_TICKS,
  WALL_MAX_RADIUS,
  WALL_MIN_RADIUS,
  WALL_RADIUS_PER_SQRT_PLAYER,
} from '@arena/shared';

export function wallTargetFor(alive: number): number {
  const r = WALL_BASE_RADIUS + WALL_RADIUS_PER_SQRT_PLAYER * Math.sqrt(Math.max(0, alive));
  return Math.min(WALL_MAX_RADIUS, Math.max(WALL_MIN_RADIUS, r));
}

export class Wall {
  radius: number;
  private targetRadius: number;
  /** Signed radius change per tick toward the target. */
  private rate = 0;

  /**
   * @param contractRate  Contraction speed relative to the paid arena (1 = paid).
   *   The practice arena uses 0.88, i.e. 12% slower (spec: within 10–15%).
   */
  constructor(
    alive = 0,
    private readonly contractRate = 1,
  ) {
    this.radius = wallTargetFor(alive);
    this.targetRadius = this.radius;
  }

  get target(): number {
    return this.targetRadius;
  }

  get contracting(): boolean {
    return this.rate < 0;
  }

  /** Call once per tick with the number of snakes alive. */
  update(alive: number): void {
    this.retarget(alive);
    if (this.rate === 0) return;
    const next = this.radius + this.rate;
    const arrived =
      Math.abs(next - this.targetRadius) < 1e-6 ||
      (this.rate > 0 && next >= this.targetRadius) ||
      (this.rate < 0 && next <= this.targetRadius);
    if (arrived) {
      this.radius = this.targetRadius;
      this.rate = 0;
    } else {
      this.radius = next;
    }
  }

  /** Death or cashout: retarget now; the radius moves on the following updates. */
  onPlayerRemoved(alive: number): void {
    this.retarget(alive);
  }

  private retarget(alive: number): void {
    const t = wallTargetFor(alive);
    if (t === this.targetRadius) return;
    this.targetRadius = t;
    const d = t - this.radius;
    const contractTicks = Math.round(WALL_CONTRACT_TICKS / this.contractRate);
    this.rate = d === 0 ? 0 : d / (d < 0 ? contractTicks : WALL_GROW_TICKS);
  }
}
