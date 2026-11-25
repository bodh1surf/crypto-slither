import type { ClientControl, InputMsg } from '@arena/shared';
import type { Player } from '../net/sessions.js';

/** What the network layer needs from a game. Arena implements this. */
export interface GameHost {
  readonly tickNo: number;
  tick(): void;
  /** Player completed hello (new or resumed). */
  join(p: Player, resumed: boolean): void;
  /** Player's connection closed. The snake keeps going for the grace period. */
  disconnected(p: Player): void;
  input(p: Player, m: InputMsg): void;
  control(p: Player, m: ClientControl): void;
  /** Graceful shutdown: end every live snake as a server fault. Returns how many were refunded. */
  shutdown(reason: string): number;
  stats(): Record<string, number>;
}
