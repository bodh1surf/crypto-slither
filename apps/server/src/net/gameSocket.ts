/**
 * Transport-neutral game connection logic: identity (hello / signed-in
 * account), ordered message handling, flood and connect limits, protocol
 * violations, and backpressure. Used by both the uWebSockets.js transport
 * (production) and the `ws` transport (tests, fallback).
 */
import {
  PROTOCOL_VERSION,
  TICK_HZ,
  decodeInput,
  parseClientControl,
  type ServerControl,
} from '@arena/shared';
import type { GameHost } from '../game/host.js';
import type { Logger } from '../logger.js';
import type { RateLimiter } from './rateLimit.js';
import type { Connection, Player, SessionManager } from './sessions.js';

/** What a transport must provide for one socket. */
export interface SocketAdapter {
  sendBinary(data: Uint8Array): void;
  sendText(text: string): void;
  close(code: number, reason: string): void;
  isOpen(): boolean;
  /** Bytes queued for this socket and not yet written to the network. */
  bufferedAmount(): number;
}

export interface GameSocketDeps {
  log: Logger;
  game: GameHost;
  sessions: SessionManager;
  wsLimiter: RateLimiter;
  resolveAccount?: (
    cookieHeader: string | undefined,
  ) => Promise<{ key: string; name: string; skin?: number } | null>;
  isAccepting: () => boolean;
  /** Allowed browser origins; empty = any (development). */
  origins: readonly string[];
}

export interface ConnectionInfo {
  ip: string;
  origin: string | undefined;
  cookie: string | undefined;
}

export interface GameConnection {
  onMessage(data: Uint8Array, isBinary: boolean): void;
  onClose(): void;
}

const MAX_MSGS_PER_SEC = 60;
/** A client this far behind skips snapshots (it catches up from the next keyframe). */
const MAX_BUFFERED_BYTES = 256 * 1024;
const text = new TextDecoder();

export function openGameConnection(
  d: GameSocketDeps,
  sock: SocketAdapter,
  info: ConnectionInfo,
): GameConnection {
  const { log, game, sessions } = d;
  const noop: GameConnection = { onMessage: () => {}, onClose: () => {} };
  if (!d.isAccepting()) {
    sock.sendText(JSON.stringify({ t: 'kicked', reason: 'shutdown' } satisfies ServerControl));
    sock.close(1012, 'shutdown');
    return noop;
  }
  if (d.origins.length > 0 && !d.origins.includes(info.origin ?? '')) {
    sock.close(4003, 'origin');
    return noop;
  }

  let skipped = 0;
  const conn: Connection = {
    ip: info.ip,
    sendBinary: (bytes) => {
      if (!sock.isOpen()) return;
      if (sock.bufferedAmount() > MAX_BUFFERED_BYTES) {
        skipped++;
        if (skipped % 100 === 1)
          log.warn({ ip: info.ip, skipped }, 'slow client: snapshots skipped');
        return;
      }
      sock.sendBinary(bytes);
    },
    sendJson: (m) => {
      if (sock.isOpen()) sock.sendText(JSON.stringify(m));
    },
    close: (code, reason) => sock.close(code, reason),
  };

  let player: Player | null = null;
  let closed = false;
  // Account (if signed in) is resolved once; the connect limit gates everything.
  const accountP = d.resolveAccount
    ? d.resolveAccount(info.cookie).catch(() => null)
    : Promise.resolve(null);
  let pending = 1;
  let queue: Promise<void> = d.wsLimiter
    .take(info.ip)
    .then((ok) => {
      if (ok) return;
      conn.sendJson({ t: 'kicked', reason: 'rate_limited' });
      sock.close(4029, 'rate_limited');
    })
    .finally(() => {
      pending--;
    });
  let windowStart = Date.now();
  let windowCount = 0;

  const violation = (why: string): void => {
    log.warn({ ip: info.ip, why, account: player?.accountKey.slice(0, 8) }, 'protocol violation');
    conn.sendJson({ t: 'kicked', reason: 'protocol' });
    sock.close(4002, 'protocol');
  };

  /** Inputs from an attached player are handled synchronously (the hot path, 20/s per player). */
  const handleInput = (data: Uint8Array): void => {
    if (!player) return violation('input before hello');
    const msg = decodeInput(data);
    if (!msg) {
      player.telemetry.malformed++;
      if (player.telemetry.malformed > 20) violation('malformed input');
      return;
    }
    game.input(player, msg);
  };

  const handleText = async (raw: string): Promise<void> => {
    const ctl = parseClientControl(raw);
    if (!ctl) return violation('bad control');
    if (ctl.t === 'hello') {
      if (player) return violation('double hello');
      const acc = await accountP;
      if (closed || !sock.isOpen()) return;
      const res = sessions.attach(conn, acc?.name ?? ctl.name, ctl.token, acc?.key);
      player = res.player;
      player.skin = acc?.skin ?? 0;
      conn.sendJson({
        t: 'welcome',
        v: PROTOCOL_VERSION,
        // Guests get a resume token; signed-in players are identified by their session cookie.
        token: acc ? null : player.accountKey,
        signedIn: acc !== null,
        tick: game.tickNo,
        tickHz: TICK_HZ,
        resumed: res.resumed,
      });
      game.join(player, res.resumed);
      return;
    }
    if (!player) return violation('control before hello');
    if (ctl.t === 'ping') {
      conn.sendJson({ t: 'pong', c: ctl.c, s: Date.now() });
      return;
    }
    game.control(player, ctl);
  };

  return {
    onMessage(data, isBinary) {
      if (closed) return;
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        windowCount = 0;
      }
      if (++windowCount > MAX_MSGS_PER_SEC) return violation('flood');
      // Fast path: nothing async in flight, so handling now preserves order.
      if (pending === 0 && isBinary) return handleInput(data);
      const copy = data.slice(); // transports may reuse the buffer after this callback
      pending++;
      queue = queue
        .then(() => {
          if (closed || !sock.isOpen()) return;
          return isBinary ? handleInput(copy) : handleText(text.decode(copy));
        })
        .catch((err: unknown) => log.warn({ err }, 'game socket handler error'))
        .finally(() => {
          pending--;
        });
      return undefined;
    },
    onClose() {
      closed = true;
      if (player && sessions.detach(player, conn, game.tickNo)) game.disconnected(player);
    },
  };
}
