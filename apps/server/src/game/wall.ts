/**
 * Phase 2 placeholder: a fixed circular lethal wall. Phase 3 replaces this
 * with the player-count-driven radius.
 */
import { WALL_BASE_RADIUS } from '@arena/shared';

export class Wall {
  radius = WALL_BASE_RADIUS;
  get target(): number {
    return this.radius;
  }
  update(_alive: number): void {}
  /** Called after a death or cashout. */
  onPlayerRemoved(_alive: number): void {}
}
