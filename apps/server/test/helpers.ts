import { decodeSnapshot, type ServerControl, type Snapshot } from '@arena/shared';
import { createLogger } from '../src/logger.js';
import { Arena } from '../src/game/arena.js';
import { SessionManager, type Connection, type Player } from '../src/net/sessions.js';

export const silentLog = createLogger('fatal', false);

export class FakeConn implements Connection {
  readonly ip = '127.0.0.1';
  json: ServerControl[] = [];
  snaps: Snapshot[] = [];
  /** Latest orb list (orbs are resent every few ticks, not every tick). */
  lastOrbs: NonNullable<Snapshot['orbs']> = [];
  closed: { code: number; reason: string } | null = null;
  sendBinary(d: Uint8Array): void {
    const s = decodeSnapshot(d);
    if (s) {
      if (s.orbs) this.lastOrbs = s.orbs;
      this.snaps.push(s);
      if (this.snaps.length > 5) this.snaps.shift();
    }
  }
  sendJson(m: ServerControl): void {
    this.json.push(m);
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
  last<T extends ServerControl['t']>(t: T): Extract<ServerControl, { t: T }> | undefined {
    for (let i = this.json.length - 1; i >= 0; i--) {
      const m = this.json[i];
      if (m && m.t === t) return m as Extract<ServerControl, { t: T }>;
    }
    return undefined;
  }
}

export function makeArena(seed = 1): { arena: Arena; sessions: SessionManager } {
  const sessions = new SessionManager();
  const arena = new Arena({
    id: 'test',
    seed,
    log: silentLog,
    onPlayerGone: (p) => sessions.remove(p),
  });
  return { arena, sessions };
}

export function joinPlayer(
  arena: Arena,
  sessions: SessionManager,
  name = 'p',
): { player: Player; conn: FakeConn } {
  const conn = new FakeConn();
  const { player, resumed } = sessions.attach(conn, name, undefined);
  arena.join(player, resumed);
  return { player, conn };
}

export function assertConserved(arena: Arena): void {
  const a = arena.audit();
  const accounted = a.inSnakes + a.inOrbs + a.houseExpired + a.refunded;
  if (accounted !== a.minted) {
    throw new Error(
      `value not conserved: minted=${a.minted} accounted=${accounted} ${JSON.stringify(a, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}`,
    );
  }
}
