/**
 * Player sessions. One live connection per account: a new connection for the
 * same account kicks the old one with a message.
 *
 * Phases 1-3 have no accounts yet, so the account key is a server-issued
 * random token the client keeps in sessionStorage (one per browser tab).
 * Phase 4 replaces the token with the authenticated account id.
 */
import { randomBytes } from 'node:crypto';
import type { ServerControl } from '@arena/shared';

export interface Connection {
  sendBinary(data: Uint8Array): void;
  sendJson(msg: ServerControl): void;
  close(code: number, reason: string): void;
  readonly ip: string;
}

export interface InputTelemetry {
  inputs: number;
  turnClamps: number;
  malformed: number;
  droppedInputs: number;
  boostTicks: number;
  maxAngleDelta: number;
  lastDivergencePx: number;
  maxDivergencePx: number;
}

export class Player {
  conn: Connection | null;
  /** Server-side practice bot. Bots never cash out and never appear in paid arenas. */
  isBot = false;
  /** Equipped cosmetic skin (wire id). Visual only. */
  skin = 0;
  /** Tick at which the connection dropped, or null while connected. */
  disconnectedAtTick: number | null = null;
  readonly telemetry: InputTelemetry = {
    inputs: 0,
    turnClamps: 0,
    malformed: 0,
    droppedInputs: 0,
    boostTicks: 0,
    maxAngleDelta: 0,
    lastDivergencePx: 0,
    maxDivergencePx: 0,
  };

  constructor(
    readonly accountKey: string,
    public name: string,
    conn: Connection,
  ) {
    this.conn = conn;
  }

  send(msg: ServerControl): void {
    this.conn?.sendJson(msg);
  }
}

export function newToken(): string {
  return randomBytes(24).toString('base64url');
}

export class SessionManager {
  private readonly byKey = new Map<string, Player>();

  get size(): number {
    return this.byKey.size;
  }

  all(): IterableIterator<Player> {
    return this.byKey.values();
  }

  get(key: string): Player | undefined {
    return this.byKey.get(key);
  }

  /**
   * Attach a connection. Known token: resume and kick any older connection.
   * Unknown or missing token: issue a fresh one (tokens are never client-chosen).
   */
  attach(
    conn: Connection,
    name: string,
    token: string | undefined,
    /** Authenticated account key. When given, it is the identity and the token is ignored. */
    accountKey?: string,
  ): { player: Player; resumed: boolean } {
    const key = accountKey ?? token;
    const existing = key ? this.byKey.get(key) : undefined;
    if (existing) {
      if (existing.conn && existing.conn !== conn) {
        existing.conn.sendJson({ t: 'kicked', reason: 'new_session' });
        existing.conn.close(4001, 'new_session');
      }
      existing.conn = conn;
      existing.name = name;
      existing.disconnectedAtTick = null;
      return { player: existing, resumed: true };
    }
    const player = new Player(accountKey ?? newToken(), name, conn);
    this.byKey.set(player.accountKey, player);
    return { player, resumed: false };
  }

  /** Mark disconnected only if `conn` is still the player's current connection. */
  detach(player: Player, conn: Connection, tick: number): boolean {
    if (player.conn !== conn) return false;
    player.conn = null;
    player.disconnectedAtTick = tick;
    return true;
  }

  remove(player: Player): void {
    this.byKey.delete(player.accountKey);
  }

  /** Send a control message to an account's live game connection, if it has one. */
  notify(accountKey: string, m: ServerControl): void {
    this.byKey.get(accountKey)?.conn?.sendJson(m);
  }

  /** True while this account has a live game connection (friends' online dot). */
  isConnected(accountKey: string): boolean {
    return this.byKey.get(accountKey)?.conn != null;
  }
}
