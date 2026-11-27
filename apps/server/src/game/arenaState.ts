/**
 * Arena state persisted for restarts:
 *   - gold on the ground (it stays in play, so it is restored, not taken)
 *   - after a crash, the snakes alive at the last snapshot, which are then
 *     refunded in full as a server fault.
 *
 * Written every few seconds (atomic tmp + rename), right after each paid entry,
 * right before cashouts are journaled, and once more, marked clean, at graceful
 * shutdown.
 *
 * Each snapshot records the money journal's position (run id + sequence). On a
 * crash restore, events the previous process journaled AFTER the snapshot are
 * applied to it, so value is never paid twice:
 *   - a journaled cashout or fault refund is subtracted from that snake's refund
 *   - orbs whose expiry was journaled are not restored (their value is the house's)
 * Value that moved only inside the arena between the snapshot and the crash
 * (deaths, pickups) is caught by the book-vs-game reconciliation alert.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { Arena } from './arena.js';
import type { JournaledEvent, Treasury } from './treasury.js';

export interface ArenaStateFile {
  v: 1 | 2;
  writtenAt: number;
  clean: boolean;
  /** Journal position at the time of the snapshot (v2). */
  run?: string;
  seq?: number;
  orbs: (Omit<ReturnType<Arena['exportOrbs']>[number], 'id'> & { id?: number })[];
  snakes: { snakeId: number; accountId: string; valueCents: string }[];
}

export class ArenaStateStore {
  private readonly path: string;
  constructor(
    dir: string,
    arenaId: string,
    /** The arena's treasury, whose journal position is saved with each snapshot. */
    private readonly treasury?: Treasury,
  ) {
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, `${arenaId}.json`);
  }

  save(arena: Arena, clean: boolean): void {
    const pos = this.treasury?.position();
    const state: ArenaStateFile = {
      v: 2,
      writtenAt: Date.now(),
      clean,
      ...(pos ? { run: pos.run, seq: pos.seq } : {}),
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
    // Durable replace: write and fsync the temp file, rename it over the old one, then
    // fsync the directory so the rename itself survives a power cut.
    const tmp = `${this.path}.tmp`;
    const fd = openSync(tmp, 'w');
    try {
      writeSync(fd, JSON.stringify(state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
    syncDir(dirname(this.path));
  }

  /**
   * Restore gold and, after a crash, refund the snakes from the last snapshot.
   * Call after `treasury.recover()`, so the previous process's journal is known.
   */
  restore(
    arena: Arena,
    treasury: Treasury,
  ): { orbsCents: bigint; crashRefunds: number; corruptFile?: string } {
    if (!existsSync(this.path)) return { orbsCents: 0n, crashRefunds: 0 };
    let s: ArenaStateFile;
    try {
      s = JSON.parse(readFileSync(this.path, 'utf8')) as ArenaStateFile;
      if (!Array.isArray(s.orbs) || !Array.isArray(s.snakes)) throw new Error('bad shape');
    } catch {
      // Unreadable (e.g. a power cut mid-write on an older build): keep it for humans, boot
      // without it. The value it held stays in the ledger's in-play balance, so the
      // reconciliation alert flags it; the caller alerts too.
      const corruptFile = `${this.path}.corrupt-${Date.now()}`;
      renameSync(this.path, corruptFile);
      this.save(arena, true);
      return { orbsCents: 0n, crashRefunds: 0, corruptFile };
    }
    const later = s.clean ? [] : eventsAfter(s, treasury.previous());
    const expired = new Set<number>();
    const paid = new Map<number, bigint>();
    for (const ev of later) {
      if (ev.kind === 'orb_expired') for (const id of ev.orbIds ?? []) expired.add(id);
      else if (ev.kind === 'cashout')
        paid.set(ev.snakeId, (paid.get(ev.snakeId) ?? 0n) + BigInt(ev.gross));
      else if (ev.snakeId !== 0)
        paid.set(ev.snakeId, (paid.get(ev.snakeId) ?? 0n) + BigInt(ev.amount));
    }
    const orbsCents = arena.restoreOrbs(
      s.orbs.filter((o) => o.id === undefined || !expired.has(o.id)),
    );
    let crashRefunds = 0;
    if (!s.clean) {
      for (const sn of s.snakes) {
        const amount = BigInt(sn.valueCents) - (paid.get(sn.snakeId) ?? 0n);
        if (amount <= 0n) continue; // already paid out through the journal
        const correlationId = `${s.writtenAt}-${sn.snakeId}`;
        treasury.record({
          kind: 'fault_refund',
          // Stable across repeated boots, so a refund can never be paid twice.
          key: `crash:${s.writtenAt}:${sn.snakeId}`,
          correlationId: cryptoUuidFrom(correlationId),
          accountId: sn.accountId,
          amount: amount.toString(),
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

/** fsync a directory so a rename in it is durable. Not supported on Windows (no-op there). */
function syncDir(dir: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch {
    // Windows cannot open or fsync a directory; NTFS journals the rename itself.
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Events the snapshot's process journaled after the snapshot was written. */
function eventsAfter(s: ArenaStateFile, journal: readonly JournaledEvent[]): JournaledEvent[] {
  if (s.run === undefined || s.seq === undefined) return []; // v1 file: no position recorded
  const seq = s.seq;
  return journal.filter((e) => e.run === s.run && (e.seq ?? 0) > seq);
}

/** Deterministic UUID-shaped id (correlation ids are UUID columns). */
function cryptoUuidFrom(seed: string): string {
  let h = 0n;
  for (const ch of seed) h = (h * 131n + BigInt(ch.charCodeAt(0))) & ((1n << 128n) - 1n);
  const hex = h.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
