/**
 * Process entry point. Long-lived: runs the tick loop and the WebSocket server.
 *
 * Graceful shutdown on SIGTERM/SIGINT:
 *   1. stop accepting connections
 *   2. freeze arenas and end every live snake as a server fault (stake refunded, no fee)
 *   3. persist (replay flush; stop money loops after their current pass; close the DB)
 *   4. close sockets, flush logs, exit
 * A deploy mid-game therefore refunds; it never just kills the process.
 */
import { randomInt } from 'node:crypto';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { Arena } from './game/arena.js';
import { FixedLoop } from './game/loop.js';
import { FileReplay } from './game/replay.js';
import { SessionManager } from './net/sessions.js';
import { buildApp } from './server.js';
import { startBank, type Bank } from './bank.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);
  const sessions = new SessionManager();
  const seed = config.ARENA_SEED ?? randomInt(0, 0xffffffff);
  const arenaId = 'usd1';
  const replay = new FileReplay(config.REPLAY_DIR, arenaId, config.REPLAY_RETENTION_DAYS);
  const arena = new Arena({
    id: arenaId,
    seed,
    log,
    replay,
    onPlayerGone: (p) => sessions.remove(p),
  });
  const loop = new FixedLoop(() => arena.tick());

  let bank: Bank | null = null;
  if (config.DATABASE_URL) {
    bank = await startBank(config, log);
  } else {
    log.warn('DATABASE_URL not set: guest play only, accounts and money disabled');
  }

  const app = await buildApp({
    config,
    log,
    game: arena,
    sessions,
    ...(bank
      ? {
          resolveAccount: bank.resolveAccount,
          registerRoutes: bank.registerRoutes,
          wsLimiter: bank.wsLimiter,
        }
      : {}),
  });
  await app.fastify.listen({ host: config.HOST, port: config.PORT });
  loop.start();

  const statsTimer = setInterval(() => {
    log.info({ ...arena.stats(), tickHist: loop.histogram.flush() }, 'tick stats');
  }, 10_000);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.warn({ signal }, 'graceful shutdown started');
    const force = setTimeout(() => {
      log.error('graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, config.SHUTDOWN_TIMEOUT_MS);
    force.unref();

    app.stopAccepting();
    loop.stop();
    clearInterval(statsTimer);
    const refunded = arena.shutdown(signal);
    log.warn({ refunded, audit: arena.audit() }, 'arena drained');
    await replay.flush();
    await app.fastify.close(); // closes remaining sockets
    await bank?.stop();
    log.warn('shutdown complete');
    log.flush();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
