/**
 * Fastify app: HTTP routes plus the game WebSocket. Long-lived process only;
 * never deploy this to serverless.
 */
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import { PROTOCOL_VERSION, TICK_HZ, type ServerControl } from '@arena/shared';
import type { WebSocket } from 'ws';
import type { Config } from './config.js';
import { flagsFrom, publicFlags } from './flags.js';
import type { Logger } from './logger.js';
import type { GameHost } from './game/host.js';
import { MemoryTokenBucket, type RateLimiter } from './net/rateLimit.js';
import { openGameConnection, type GameSocketDeps } from './net/gameSocket.js';
import type { SessionManager } from './net/sessions.js';

export interface AppDeps {
  config: Config;
  log: Logger;
  game: GameHost;
  sessions: SessionManager;
  wsLimiter?: RateLimiter;
  /** Resolve a signed-in account from the upgrade request's Cookie header. */
  resolveAccount?: (
    cookieHeader: string | undefined,
  ) => Promise<{ key: string; name: string; skin?: number } | null>;
  /** Register additional routes (accounts, wallet, trust surface) before listening. */
  registerRoutes?: (f: FastifyInstance) => Promise<void>;
}

export interface App {
  fastify: FastifyInstance;
  /** Connection handler dependencies, shared with the uWebSockets.js transport. */
  gameDeps: GameSocketDeps;
  /** Stop accepting new game connections (first step of graceful shutdown). */
  stopAccepting(): void;
  readonly accepting: boolean;
}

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

  // Security headers on every response. The server only returns JSON and redirects (the
  // client is a static site with its own headers, see apps/client/public/_headers), so the
  // content policy can forbid everything.
  const hsts = config.NODE_ENV === 'production';
  fastify.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    if (hsts) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
  });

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
  // Lets account routes (friends) show who is online without reaching into the game.
  fastify.decorate('notify', (accountId: bigint, m: ServerControl) =>
    sessions.notify(`acct:${accountId.toString()}`, m),
  );
  fastify.decorate('gameStats', () => game.stats());
  fastify.decorate('isOnline', (accountId: bigint) =>
    sessions.isConnected(`acct:${accountId.toString()}`),
  );
  if (deps.registerRoutes) await deps.registerRoutes(fastify);

  const gameDeps: GameSocketDeps = {
    log,
    game,
    sessions,
    wsLimiter,
    ...(deps.resolveAccount ? { resolveAccount: deps.resolveAccount } : {}),
    isAccepting: () => accepting,
    origins,
  };

  // `ws` transport on the HTTP port (tests and fallback). Production runs the
  // same handler on uWebSockets.js (see net/uwsTransport.ts, GAME_TRANSPORT).
  fastify.get('/ws', { websocket: true }, (socket: WebSocket, req) => {
    const game_ = openGameConnection(
      gameDeps,
      {
        sendBinary: (d) => socket.send(d, { binary: true }),
        sendText: (t) => socket.send(t),
        close: (code, reason) => socket.close(code, reason),
        isOpen: () => socket.readyState === socket.OPEN,
        bufferedAmount: () => socket.bufferedAmount,
      },
      { ip: req.ip, origin: req.headers.origin, cookie: req.headers.cookie },
    );
    socket.on('message', (data: Buffer, isBinary: boolean) =>
      game_.onMessage(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), isBinary),
    );
    socket.on('close', () => game_.onClose());
    socket.on('error', (err) => log.debug({ err }, 'socket error'));
  });

  return {
    fastify,
    gameDeps,
    stopAccepting: () => {
      accepting = false;
    },
    get accepting() {
      return accepting;
    },
  };
}
