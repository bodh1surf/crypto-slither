/**
 * Client-side prediction for the player's own snake, with server
 * reconciliation. Pure logic, no DOM: also used by the headless test clients.
 *
 * Each client tick: record the intent, step the local copy with the same
 * shared stepSnake() the server runs. On each snapshot: compare our predicted
 * state at the server's ackSeq with the server's state (divergence), rewind to
 * the server state and replay every intent the server has not applied yet.
 */
import {
  cloneMotion,
  stepSnake,
  type Intent,
  type MotionState,
  type SnakeView,
} from '@arena/shared';

/** Divergence above this (px) snaps to the server; below it we blend. */
export const RECONCILE_SNAP_PX = 6;

interface HistoryEntry {
  intent: Intent;
  headX: number;
  headY: number;
}

export class Predictor {
  state: MotionState | null = null;
  /** State before the latest local step, for render interpolation. */
  prev: MotionState | null = null;
  private history: HistoryEntry[] = [];
  lastDivergencePx = 0;

  reset(): void {
    this.state = null;
    this.prev = null;
    this.history = [];
    this.lastDivergencePx = 0;
  }

  /** Apply one local tick of intent. */
  step(intent: Intent): void {
    if (this.state) {
      this.prev = cloneMotion(this.state);
      stepSnake(this.state, intent);
      this.history.push({
        intent,
        headX: this.state.points[0] as number,
        headY: this.state.points[1] as number,
      });
    } else {
      // No authoritative state yet: remember the intent so it is replayed later.
      this.history.push({ intent, headX: Number.NaN, headY: Number.NaN });
    }
    if (this.history.length > 120) this.history.shift();
  }

  /**
   * Reconcile with authoritative state. Returns the divergence in px between
   * what we predicted for ackSeq and what the server computed (-1 if unknown).
   */
  reconcile(server: SnakeView, ackSeq: number): number {
    const serverState: MotionState = {
      angle: server.angle,
      points: Array.from(server.points),
      mass: server.mass,
    };
    const acked = this.history.find((h) => h.intent.seq === ackSeq);
    let divergence = -1;
    if (acked && Number.isFinite(acked.headX)) {
      divergence = Math.hypot(
        acked.headX - (serverState.points[0] as number),
        acked.headY - (serverState.points[1] as number),
      );
      this.lastDivergencePx = divergence;
    }
    // Drop acknowledged history, then replay what remains on top of the server state.
    this.history = this.history.filter((h) => h.intent.seq > ackSeq);
    const replayed = serverState;
    for (const h of this.history) {
      stepSnake(replayed, h.intent);
      h.headX = replayed.points[0] as number;
      h.headY = replayed.points[1] as number;
    }
    const old = this.state;
    if (!old) {
      this.state = replayed;
      this.prev = cloneMotion(replayed);
      return divergence;
    }
    const dx = (replayed.points[0] as number) - (old.points[0] as number);
    const dy = (replayed.points[1] as number) - (old.points[1] as number);
    if (Math.hypot(dx, dy) > RECONCILE_SNAP_PX) {
      this.state = replayed;
    } else {
      // Small error: keep the replayed body but ease the head so it does not visibly jump.
      replayed.points[0] = (old.points[0] as number) + dx * 0.5;
      replayed.points[1] = (old.points[1] as number) + dy * 0.5;
      this.state = replayed;
    }
    return divergence;
  }
}
