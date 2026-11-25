/**
 * Game socket on uWebSockets.js: a C++ WebSocket server whose per-message
 * send cost is several times lower than `ws`, which is what limits a 20 Hz
 * snapshot fan-out to 1,000 players. HTTP stays on Fastify; this listens on
 * its own port (GAME_PORT) and a reverse proxy routes /ws to it.
 */
import uWS from 'uWebSockets.js';
import type { Logger } from '../logger.js';
import { openGameConnection, type GameConnection, type GameSocketDeps } from './gameSocket.js';

interface UserData {
  ip: string;
  origin: string | undefined;
  cookie: string | undefined;
  conn: GameConnection | null;
  open: boolean;
}

export interface UwsTransport {
  readonly port: number;
  /** Stop listening and close every game socket. */
  close(): void;
}

export function startUwsTransport(
  deps: GameSocketDeps,
  opts: { host: string; port: number; trustProxy: boolean; log: Logger },
): Promise<UwsTransport> {
  const sockets = new Set<uWS.WebSocket<UserData>>();
  const app = uWS.App();
  app.ws<UserData>('/ws', {
    compression: uWS.DISABLED,
    maxPayloadLength: 1024,
    // Clients ping every 2 s and bots send inputs at 20 Hz; 30 s of silence means gone.
    idleTimeout: 30,
    sendPingsAutomatically: true,
    // Per-socket queue limit; gameSocket skips snapshots well before this.
    maxBackpressure: 1024 * 1024,
    upgrade: (res, req, context) => {
      const forwarded = req.getHeader('x-forwarded-for');
      const ip =
        opts.trustProxy && forwarded
          ? (forwarded.split(',')[0] ?? '').trim()
          : Buffer.from(res.getRemoteAddressAsText()).toString();
      const userData: UserData = {
        ip,
        origin: req.getHeader('origin') || undefined,
        cookie: req.getHeader('cookie') || undefined,
        conn: null,
        open: false,
      };
      res.upgrade(
        userData,
        req.getHeader('sec-websocket-key'),
        req.getHeader('sec-websocket-protocol'),
        req.getHeader('sec-websocket-extensions'),
        context,
      );
    },
    open: (ws) => {
      const u = ws.getUserData();
      u.open = true;
      sockets.add(ws);
      u.conn = openGameConnection(
        deps,
        {
          // Sends happen from the tick timer (outside uWS callbacks), so cork them.
          sendBinary: (d) => {
            if (u.open) ws.cork(() => ws.send(d, true));
          },
          sendText: (t) => {
            if (u.open) ws.cork(() => ws.send(t, false));
          },
          close: (code, reason) => {
            if (u.open) ws.end(code, reason);
          },
          isOpen: () => u.open,
          bufferedAmount: () => (u.open ? ws.getBufferedAmount() : 0),
        },
        { ip: u.ip, origin: u.origin, cookie: u.cookie },
      );
    },
    message: (ws, message, isBinary) => {
      // `message` is only valid during this callback; gameSocket copies when it defers.
      ws.getUserData().conn?.onMessage(new Uint8Array(message), isBinary);
    },
    close: (ws) => {
      const u = ws.getUserData();
      u.open = false;
      sockets.delete(ws);
      u.conn?.onClose();
    },
  });
  return new Promise((resolve, reject) => {
    app.listen(opts.host, opts.port, (listenSocket) => {
      if (!listenSocket) {
        reject(new Error(`uWebSockets.js could not listen on ${opts.host}:${opts.port}`));
        return;
      }
      const port = uWS.us_socket_local_port(listenSocket);
      opts.log.info({ port }, 'game socket (uWebSockets.js) listening');
      resolve({
        port,
        close: () => {
          uWS.us_listen_socket_close(listenSocket);
          for (const ws of [...sockets]) {
            try {
              ws.end(1001, 'shutdown');
            } catch {
              // already closed
            }
          }
        },
      });
    });
  });
}
