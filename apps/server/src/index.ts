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
import { TIERS, type Tier } from '@arena/shared';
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
  const mainReplay = new FileReplay(config.REPLAY_DIR, 'usd1', config.REPLAY_RETENTION_DAYS);
  let bank: Bank | null = null;
  if (config.DATABASE_URL) {
    bank = await startBank(config, log);
  } else {
    log.warn('DATABASE_URL not set: guest play only, accounts and money disabled');
  }

  const flags = flagsFrom(config);
  // One paid arena per enabled stake tier ($1 always; $10 and $100 behind flags).
  const enabledTiers = [
    TIERS.usd1,
    ...(flags.tier10 ? [TIERS.usd10] : []),
    ...(flags.tier100 ? [TIERS.usd100] : []),
  ];
  const replays = new Map<string, FileReplay>();
  // Bound once each arena's state store exists (paid arenas only).
  const stateSavers = new Map<string, () => void>();
  const makeArena = (tier: Tier, i: number): Arena => {
    const replay =
      i === 0
        ? mainReplay
        : new FileReplay(config.REPLAY_DIR, tier.id, config.REPLAY_RETENTION_DAYS);
    replays.set(tier.id, replay);
    return new Arena({
      id: tier.id,
      seed: (seed + i * 0x9e3779b9) >>> 0,
      log,
      replay,
      tier,
      onPlayerGone: (p) => sessions.remove(p),
      paid: bank !== null,
      ...(bank
        ? {
            treasury: bank.treasuryFor(tier.id),
            onLifeEnded: (info) =>
              bank?.recordLife(info.accountId, {
                kills: info.kills,
                secondsAlive: info.secondsAlive,
                cashedOut: info.cashedOut,
              }),
            onSuspicious: (kind, details) => bank?.alerts.raise('suspicious_play', kind, details),
            saveState: () => stateSavers.get(tier.id)?.(),
          }
        : {}),
    });
  };
  const arenas = enabledTiers.map(makeArena);
  const arena = arenas[0] as Arena;
  const states = bank
    ? arenas.map((a) => ({
        a,
        store: new ArenaStateStore(config.ARENA_STATE_DIR, a.tier.id, bank.treasuryFor(a.tier.id)),
      }))
    : [];
  if (bank) {
    for (const { a, store } of states) {
      const r = store.restore(a, bank.treasuryFor(a.tier.id));
      if (r.corruptFile) {
        bank.alerts.raise('book_game_mismatch', `state-file:${a.tier.id}`, {
          reason: 'arena state file unreadable; booted without it',
          keptAs: r.corruptFile,
        });
      }
      log.info(
        { tier: a.tier.id, orbsCents: r.orbsCents.toString(), crashRefunds: r.crashRefunds },
        'arena state restored',
      );
      stateSavers.set(a.tier.id, () => store.save(a, false));
    }
    bank.watchArenas(arenas);
  }
  const stateTimer = states.length
    ? setInterval(() => {
        for (const { a, store } of states) store.save(a, false);
      }, 5000)
    : null;
  const router = new GameRouter(
    arena,
    {
      enabled: flags.practiceArena,
      maxSessions: config.PRACTICE_MAX_SESSIONS,
      bots: config.PRACTICE_BOTS,
      skill: config.PRACTICE_BOT_SKILL,
    },
    log,
    arenas.slice(1),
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
    for (const { a, store } of states) store.save(a, true);
    log.warn(
      { refunded, audits: arenas.map((a) => ({ tier: a.tier.id, ...a.audit() })) },
      'arenas drained',
    );
    for (const r of replays.values()) await r.flush();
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
