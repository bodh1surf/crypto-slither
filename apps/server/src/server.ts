/**
 * Fastify app: HTTP routes plus the game WebSocket. Long-lived process only;
 * never deploy this to serverless.
 */
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import { decodeInput, parseClientControl, PROTOCOL_VERSION, TICK_HZ } from '@arena/shared';
import type { WebSocket } from 'ws';
import type { Config } from './config.js';
import { flagsFrom, publicFlags } from './flags.js';
import type { Logger } from './logger.js';
import type { GameHost } from './game/host.js';
import { MemoryTokenBucket, type RateLimiter } from './net/rateLimit.js';
import { SessionManager, type Connection, type Player } from './net/sessions.js';

export interface AppDeps {
  config: Config;
  log: Logger;
  game: GameHost;
  sessions: SessionManager;
  wsLimiter?: RateLimiter;
  /** Resolve a signed-in account from the upgrade request's Cookie header. */
  resolveAccount?: (
    cookieHeader: string | undefined,
  ) => Promise<{ key: string; name: string } | null>;
  /** Register additional routes (accounts, wallet, trust surface) before listening. */
  registerRoutes?: (f: FastifyInstance) => Promise<void>;
}

export interface App {
  fastify: FastifyInstance;
  /** Stop accepting new game connections (first step of graceful shutdown). */
  stopAccepting(): void;
  readonly accepting: boolean;
}

const MAX_MSGS_PER_SEC = 60;

export async function buildApp(deps: AppDeps): Promise<App> {
  const { config, log, game, sessions } = deps;
  const flags = flagsFrom(config);
  const wsLimiter =
    deps.wsLimiter ??
    new MemoryTokenBucket(config.RL_WS_CONNECT_PER_MIN, config.RL_WS_CONNECT_PER_MIN);
  const origins = config.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let accepting = true;

  const fastify = Fastify({
    loggerInstance: log as FastifyBaseLogger,
    trustProxy: true,
  }) as unknown as FastifyInstance;
  // Per-request access logs are noise at 20 Hz traffic; routes log warnings and errors only.
  fastify.addHook('onRoute', (opts) => {
    opts.logLevel ??= 'warn';
  });
  await fastify.register(rateLimit, {
    max: config.RL_HTTP_PER_MIN,
    timeWindow: '1 minute',
    // WebSocket upgrades have their own connect limiter (RL_WS_CONNECT_PER_MIN); don't count them twice.
    allowList: (req) => req.url === '/ws',
  });
  await fastify.register(websocket, { options: { maxPayload: 1024 } });

  fastify.addHook('onSend', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && (origins.length === 0 || origins.includes(origin))) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'origin');
    }
  });

  fastify.get('/health', async () => ({ ok: true, accepting, tick: game.tickNo }));
  fastify.get('/api/status', async () => ({
    protocol: PROTOCOL_VERSION,
    tickHz: TICK_HZ,
    ...game.stats(),
  }));
  fastify.get('/api/flags', async () => publicFlags(flags));
  if (deps.registerRoutes) await deps.registerRoutes(fastify);

  fastify.get('/ws', { websocket: true }, (socket: WebSocket, req) => {
    const ip = req.ip;
    if (!accepting) {
      socket.send(JSON.stringify({ t: 'kicked', reason: 'shutdown' }));
      socket.close(1012, 'shutdown');
      return;
    }
    if (origins.length > 0 && !origins.includes(req.headers.origin ?? '')) {
      socket.close(4003, 'origin');
      return;
    }

    const conn: Connection = {
      ip,
      sendBinary: (d) => {
        if (socket.readyState === socket.OPEN) socket.send(d, { binary: true });
      },
      sendJson: (m) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
      },
      close: (code, reason) => socket.close(code, reason),
    };

    let player: Player | null = null;
    // Resolve the account (if signed in) once per connection; messages are handled in order after it.
    const accountP = deps.resolveAccount
      ? deps.resolveAccount(req.headers.cookie).catch(() => null)
      : Promise.resolve(null);
    // The connect rate limit gates the queue, so no message is handled before it passes.
    let queue: Promise<void> = wsLimiter.take(ip).then((ok) => {
      if (ok) return;
      socket.send(JSON.stringify({ t: 'kicked', reason: 'rate_limited' }));
      socket.close(4029, 'rate_limited');
    });
    let windowStart = Date.now();
    let windowCount = 0;

    const protocolViolation = (why: string): void => {
      log.warn({ ip, why, account: player?.accountKey.slice(0, 8) }, 'protocol violation');
      conn.sendJson({ t: 'kicked', reason: 'protocol' });
      socket.close(4002, 'protocol');
    };

    socket.on('message', (data: Buffer, isBinary: boolean) => {
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        windowCount = 0;
      }
      if (++windowCount > MAX_MSGS_PER_SEC) return protocolViolation('flood');
      queue = queue
        .then(() => handle(data, isBinary))
        .catch((err: unknown) => log.warn({ err }, 'ws handler error'));
      return undefined;
    });

    const handle = async (data: Buffer, isBinary: boolean): Promise<void> => {
      if (socket.readyState !== socket.OPEN) return;
      if (isBinary) {
        if (!player) return protocolViolation('input before hello');
        const msg = decodeInput(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        if (!msg) {
          player.telemetry.malformed++;
          if (player.telemetry.malformed > 20) protocolViolation('malformed input');
          return;
        }
        game.input(player, msg);
        return;
      }

      const ctl = parseClientControl(data.toString('utf8'));
      if (!ctl) return protocolViolation('bad control');
      if (ctl.t === 'hello') {
        if (player) return protocolViolation('double hello');
        const acc = await accountP;
        if (socket.readyState !== socket.OPEN) return;
        const res = sessions.attach(conn, acc?.name ?? ctl.name, ctl.token, acc?.key);
        player = res.player;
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
      if (!player) return protocolViolation('control before hello');
      if (ctl.t === 'ping') {
        conn.sendJson({ t: 'pong', c: ctl.c, s: Date.now() });
        return;
      }
      game.control(player, ctl);
    };

    socket.on('close', () => {
      if (player && sessions.detach(player, conn, game.tickNo)) game.disconnected(player);
    });
    socket.on('error', (err) => log.debug({ err }, 'socket error'));
  });

  return {
    fastify,
    stopAccepting: () => {
      accepting = false;
    },
    get accepting() {
      return accepting;
    },
  };
}
