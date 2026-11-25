/**
 * Arena state persisted for restarts:
 *   - gold on the ground (it stays in play, so it is restored, not taken)
 *   - after a crash, the snakes alive at the last snapshot, which are then
 *     refunded in full as a server fault.
 * Written every few seconds (atomic tmp + rename) and once more, marked
 * clean, at graceful shutdown. Value that moved between the last snapshot and
 * a crash is caught by the book-vs-game reconciliation alert for human review.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Arena } from './arena.js';
import type { Treasury } from './treasury.js';

export interface ArenaStateFile {
  v: 1;
  writtenAt: number;
  clean: boolean;
  orbs: ReturnType<Arena['exportOrbs']>;
  snakes: { snakeId: number; accountId: string; valueCents: string }[];
}

export class ArenaStateStore {
  private readonly path: string;
  constructor(dir: string, arenaId: string) {
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, `${arenaId}.json`);
  }

  save(arena: Arena, clean: boolean): void {
    const state: ArenaStateFile = {
      v: 1,
      writtenAt: Date.now(),
      clean,
      orbs: arena.exportOrbs(),
      snakes: clean
        ? []
        : [...arena.snakes.values()]
            .filter((s) => s.accountId !== null && s.value > 0n)
            .map((s) => ({
              snakeId: s.id,
              accountId: (s.accountId as bigint).toString(),
              valueCents: s.value.toString(),
            })),
    };
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, this.path);
  }

  /** Restore gold and, after a crash, refund the snakes from the last snapshot. */
  restore(arena: Arena, treasury: Treasury): { orbsCents: bigint; crashRefunds: number } {
    if (!existsSync(this.path)) return { orbsCents: 0n, crashRefunds: 0 };
    const s = JSON.parse(readFileSync(this.path, 'utf8')) as ArenaStateFile;
    const orbsCents = arena.restoreOrbs(s.orbs);
    let crashRefunds = 0;
    if (!s.clean) {
      for (const sn of s.snakes) {
        const correlationId = `${s.writtenAt}-${sn.snakeId}`;
        treasury.record({
          kind: 'fault_refund',
          // Stable across repeated boots, so a refund can never be paid twice.
          key: `crash:${s.writtenAt}:${sn.snakeId}`,
          correlationId: cryptoUuidFrom(correlationId),
          accountId: sn.accountId,
          amount: sn.valueCents,
          tick: 0,
          snakeId: sn.snakeId,
        });
        crashRefunds++;
      }
    }
    this.save(arena, true);
    return { orbsCents, crashRefunds };
  }
}

/** Deterministic UUID-shaped id (correlation ids are UUID columns). */
function cryptoUuidFrom(seed: string): string {
  let h = 0n;
  for (const ch of seed) h = (h * 131n + BigInt(ch.charCodeAt(0))) & ((1n << 128n) - 1n);
  const hex = h.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
