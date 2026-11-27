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
import { ArenaStateStore } from './game/arenaState.js';
import { flagsFrom } from './flags.js';
import { GameRouter } from './game/router.js';
import { startUwsTransport, type UwsTransport } from './net/uwsTransport.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);
  const sessions = new SessionManager();
  const seed = config.ARENA_SEED ?? randomInt(0, 0xffffffff);
  const arenaId = 'usd1';
  const replay = new FileReplay(config.REPLAY_DIR, arenaId, config.REPLAY_RETENTION_DAYS);
  let bank: Bank | null = null;
  if (config.DATABASE_URL) {
    bank = await startBank(config, log);
  } else {
    log.warn('DATABASE_URL not set: guest play only, accounts and money disabled');
  }

  const flags = flagsFrom(config);
  const arena = new Arena({
    id: arenaId,
    seed,
    log,
    replay,
    onPlayerGone: (p) => sessions.remove(p),
    paid: bank !== null,
    partialCashout: flags.partialCashout,
    ...(bank
      ? {
          treasury: bank.treasury,
          onLifeEnded: (info) =>
            bank?.recordLife(info.accountId, {
              kills: info.kills,
              secondsAlive: info.secondsAlive,
              cashedOut: info.cashedOut,
            }),
          onSuspicious: (kind, details) => bank?.alerts.raise('suspicious_play', kind, details),
        }
      : {}),
  });
  const state = bank ? new ArenaStateStore(config.ARENA_STATE_DIR, arenaId) : null;
  if (bank && state) {
    const r = state.restore(arena, bank.treasury);
    log.info(
      { orbsCents: r.orbsCents.toString(), crashRefunds: r.crashRefunds },
      'arena state restored',
    );
    bank.watchArena(arena);
  }
  const stateTimer = state ? setInterval(() => state.save(arena, false), 5000) : null;
  const router = new GameRouter(
    arena,
    {
      enabled: flags.practiceArena,
      maxSessions: config.PRACTICE_MAX_SESSIONS,
      bots: config.PRACTICE_BOTS,
      skill: config.PRACTICE_BOT_SKILL,
    },
    log,
  );
  const loop = new FixedLoop(() => router.tick());

  const app = await buildApp({
    config,
    log,
    game: router,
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
  const uws: UwsTransport | null =
    config.GAME_TRANSPORT === 'uws'
      ? await startUwsTransport(app.gameDeps, {
          host: config.HOST,
          port: config.GAME_PORT,
          trustProxy: true,
          log,
        })
      : null;
  loop.start();

  const statsTimer = setInterval(() => {
    log.info({ ...router.stats(), tickHist: loop.histogram.flush() }, 'tick stats');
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
    if (stateTimer) clearInterval(stateTimer);
    const refunded = router.shutdown(signal);
    state?.save(arena, true);
    log.warn({ refunded, audit: arena.audit() }, 'arena drained');
    await replay.flush();
    uws?.close();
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
