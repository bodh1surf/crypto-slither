/**
 * Wires the money side together: database, ledger, Terms, price feed,
 * keystore, chain, deposits, outbox, custody, and their background loops.
 * Only started when DATABASE_URL is configured.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Redis } from 'ioredis';
import type { FastifyInstance } from 'fastify';
import { LogAlertSink } from './alerts.js';
import { registerApi, SESSION_COOKIE } from './api.js';
import { resolveSession } from './auth/accounts.js';
import { equippedSkin } from './auth/cosmetics.js';
import { skinById } from '@arena/shared';
import { loadTerms, publishTerms } from './auth/terms.js';
import type { Config } from './config.js';
import { createDb, migrate, type Db } from './db/db.js';
import { ensureSystemAccounts } from './ledger/ledger.js';
import type { Logger } from './logger.js';
import { FixedPriceSource, HermesPriceSource, PriceFeed } from './price/price.js';
import { MemoryTokenBucket, type RateLimiter } from './net/rateLimit.js';
import { RedisTokenBucket } from './net/redisRateLimit.js';
import { RpcChain, type Chain } from './solana/chain.js';
import { Custody, custodyPostings } from './solana/custody.js';
import { DepositService, HeliusRegistrar, noRegistrar } from './solana/deposits.js';
import { initKeystoreFile, loadKeystoreFile, type KeyStore } from './solana/keystore.js';
import { ChainOutbox } from './solana/outbox.js';
import { WithdrawalService, isValidDestination } from './solana/withdrawals.js';
import { OwnerPayouts } from './solana/ownerPayouts.js';
import { Leaderboard, recordLife } from './auth/progress.js';
import { googleExchanger, type GoogleExchanger } from './auth/google.js';
import { TIERS, type LifeSummary } from '@arena/shared';
import { LedgerTreasury, alertUnposted, type Treasury } from './game/treasury.js';
import { L, balanceOf } from './ledger/ledger.js';
import type { AlertSink } from './alerts.js';
import { join } from 'node:path';
import { AccountSecurity } from './auth/security.js';
import { createMailer, type Mailer } from './mail/mailer.js';
import { LoopHealth } from './statusApi.js';

export interface Bank {
  db: Db;
  registerRoutes(f: FastifyInstance): Promise<void>;
  resolveAccount(
    cookieHeader: string | undefined,
  ): Promise<{ key: string; name: string; skin: number } | null>;
  wsLimiter: RateLimiter;
  /** Ledger link for each paid tier's arena (each journal replayed at boot). */
  treasuryFor(tierId: string): Treasury;
  alerts: AlertSink;
  /** Award XP and stats when a paid snake's life ends (fire-and-forget; not a money path). */
  recordLife(accountId: bigint, l: LifeSummary): void;
  /** Start periodic book-vs-game reconciliation for an arena. */
  watchArenas(
    arenas: readonly { valueInPlay(): bigint; pendingEntryCount(): number; tier: { id: string } }[],
  ): void;
  stop(): Promise<void>;
}

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export async function startBank(
  config: Config,
  log: Logger,
  overrides: {
    chain?: Chain;
    keystore?: KeyStore;
    googleExchange?: GoogleExchanger;
    mailer?: Mailer;
  } = {},
): Promise<Bank> {
  if (!config.DATABASE_URL) throw new Error('DATABASE_URL is required for the money side');
  const db = createDb(config.DATABASE_URL);
  if (config.MIGRATE_ON_BOOT) {
    const applied = await migrate(db);
    if (applied.length) log.info({ applied }, 'migrations applied');
  }
  await ensureSystemAccounts(db);

  const terms = loadTerms(config.TERMS_DIR, {
    COMPANY_NAME: config.COMPANY_NAME,
    COMPANY_ADDRESS: config.COMPANY_ADDRESS,
  });
  await publishTerms(db, terms);
  log.info({ version: terms.version, hash: terms.hash.slice(0, 12) }, 'terms published');

  // Keystore: auto-created only in development; elsewhere it must already exist.
  let keystore = overrides.keystore;
  if (!keystore) {
    const pass = config.KEYSTORE_PASSPHRASE;
    if (!pass) throw new Error('KEYSTORE_PASSPHRASE is required');
    if (!existsSync(config.KEYSTORE_PATH)) {
      if (config.NODE_ENV !== 'development' || config.SOLANA_CLUSTER !== 'devnet') {
        throw new Error(`keystore not found at ${config.KEYSTORE_PATH}`);
      }
      initKeystoreFile(config.KEYSTORE_PATH, pass);
      log.warn({ path: config.KEYSTORE_PATH }, 'created a new DEVNET keystore');
    }
    keystore = loadKeystoreFile(config.KEYSTORE_PATH, pass);
  }

  const alerts = new LogAlertSink(log, config.ALERT_WEBHOOK_URL);
  const price = new PriceFeed(
    config.PRICE_SOURCE === 'fixed'
      ? new FixedPriceSource(config.PRICE_FIXED_MICRO_USD)
      : new HermesPriceSource(
          config.PYTH_HERMES_URL,
          config.PYTH_SOL_USD_FEED,
          config.PYTH_API_KEY,
        ),
    config.PRICE_MAX_AGE_MS,
    log,
  );
  price.start(config.PRICE_POLL_MS);

  const chain = overrides.chain ?? new RpcChain(config.SOLANA_RPC_URL);
  const registrar =
    config.HELIUS_API_KEY && config.HELIUS_WEBHOOK_ID
      ? new HeliusRegistrar(config.HELIUS_API_KEY, config.HELIUS_WEBHOOK_ID)
      : noRegistrar;
  if (registrar === noRegistrar)
    log.warn(
      'HELIUS_API_KEY/HELIUS_WEBHOOK_ID not set: new deposit addresses are not registered with the webhook',
    );

  const deposits = new DepositService({
    db,
    chain,
    keystore,
    price,
    registrar,
    alerts,
    log,
    minDepositLamports: config.MIN_DEPOSIT_LAMPORTS,
  });

  const hot = keystore.hotKeypair();
  let ownerPayouts: OwnerPayouts | null = null;
  if (config.FLAG_OWNER_DRAWS && config.OWNER_PAYOUT_ADDRESS) {
    if (!isValidDestination(config.OWNER_PAYOUT_ADDRESS)) {
      throw new Error('OWNER_PAYOUT_ADDRESS is not a valid Solana wallet address');
    }
    ownerPayouts = new OwnerPayouts({
      db,
      price,
      log,
      cfg: {
        address: config.OWNER_PAYOUT_ADDRESS,
        hotAddress: hot.publicKey.toBase58(),
        minCents: config.OWNER_DRAW_MIN_CENTS,
        reserveBps: config.OWNER_DRAW_RESERVE_BPS,
      },
    });
    log.info({ to: config.OWNER_PAYOUT_ADDRESS }, 'owner payouts enabled');
  }
  const withdrawals = new WithdrawalService({
    db,
    chain,
    price,
    log,
    hotAddress: hot.publicKey.toBase58(),
    limits: {
      minCents: config.WITHDRAW_MIN_CENTS,
      maxPerDay: config.WITHDRAW_MAX_PER_DAY,
      maxCentsPerDay: config.WITHDRAW_MAX_CENTS_PER_DAY,
      requirePlayAfterDeposit: config.WITHDRAW_REQUIRE_PLAY_AFTER_DEPOSIT,
      securityHolds: config.WITHDRAW_SECURITY_HOLDS,
    },
  });
  if (!config.WITHDRAW_SECURITY_HOLDS)
    log.warn(
      'WITHDRAW_SECURITY_HOLDS=false: withdrawals skip the address book, hold and 2FA checks',
    );

  // Account safety: email, 2FA and the withdrawal address book.
  const mailer = overrides.mailer ?? createMailer(config, log, alerts);
  if (config.MAIL_PROVIDER === 'log')
    log.warn(
      'MAIL_PROVIDER=log: emails (verification, reset, address links) go to this log, not inboxes',
    );
  let totpKey: Buffer;
  if (config.TOTP_KEY) totpKey = Buffer.from(config.TOTP_KEY, 'hex');
  else {
    // Development and tests only (production refuses to boot without TOTP_KEY).
    totpKey = createHash('sha256').update('snake-arena development totp key').digest();
    if (config.NODE_ENV === 'development') log.warn('TOTP_KEY not set: using the development key');
  }
  const security = new AccountSecurity({
    db,
    mailer,
    log,
    cfg: {
      baseUrl: config.PUBLIC_BASE_URL ?? 'http://localhost:5173',
      addressHoldHours: config.WITHDRAW_ADDRESS_HOLD_HOURS,
      freezeHours: config.SECURITY_FREEZE_HOURS,
      totpKey,
      issuer: 'Snake Arena',
      maxAddresses: config.WITHDRAW_MAX_ADDRESSES,
    },
    isValidAddress: isValidDestination,
    isOwnAddress: async (a) => {
      if (a === hot.publicKey.toBase58()) return true;
      const r = await db.query('SELECT 1 FROM deposit_addresses WHERE address = $1', [a]);
      return (r.rowCount ?? 0) > 0;
    },
  });
  const loops = new LoopHealth();
  const startedAt = Date.now();
  const outbox = new ChainOutbox({
    db,
    chain,
    alerts,
    log,
    settlementPostings: custodyPostings,
    onFailed: async (row) => {
      await withdrawals.onTransferFailed(row);
      await ownerPayouts?.onTransferFailed(row);
    },
    signerFor: async (address) => {
      if (address === hot.publicKey.toBase58()) return hot;
      const r = await db.query<{ derivation_index: number }>(
        'SELECT derivation_index FROM deposit_addresses WHERE address = $1',
        [address],
      );
      const idx = r.rows[0]?.derivation_index;
      if (idx === undefined) throw new Error(`no signer for ${address}`);
      return keystore.depositKeypair(idx);
    },
  });
  const custody = new Custody({
    db,
    chain,
    keystore,
    price,
    alerts,
    log,
    cfg: {
      sweepThresholdLamports: config.SWEEP_THRESHOLD_LAMPORTS,
      hotMaxLiabilityBps: config.HOT_WALLET_MAX_LIABILITY_BPS,
      coldAddress: config.COLD_WALLET_ADDRESS,
    },
    backfill: (signatures) => deposits.enqueueSignatures(signatures),
  });
  log.info({ hotWallet: custody.hotAddress, cluster: config.SOLANA_CLUSTER }, 'custody ready');

  const redis = config.REDIS_URL
    ? new Redis(config.REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 1 })
    : null;
  const limiter = (name: string, perMin: number): RateLimiter =>
    redis
      ? new RedisTokenBucket(redis, name, perMin, perMin, log)
      : new MemoryTokenBucket(perMin, perMin);

  const leaderboard = new Leaderboard(db, alerts, log);
  const googleCfg =
    config.GOOGLE_CLIENT_ID &&
    config.GOOGLE_CLIENT_SECRET &&
    config.PUBLIC_BASE_URL &&
    config.COOKIE_SECRET
      ? {
          clientId: config.GOOGLE_CLIENT_ID,
          clientSecret: config.GOOGLE_CLIENT_SECRET,
          redirectUri: `${config.PUBLIC_BASE_URL.replace(/\/$/, '')}/api/auth/google/callback`,
        }
      : null;
  const google = googleCfg
    ? { cfg: googleCfg, exchange: overrides.googleExchange ?? googleExchanger(googleCfg) }
    : null;
  if (!google)
    log.info(
      'Google sign-in not configured (GOOGLE_CLIENT_ID/SECRET, PUBLIC_BASE_URL, COOKIE_SECRET)',
    );
  // One journal per tier. All are replayed at boot, including tiers that are now switched off.
  const treasuries = new Map<string, LedgerTreasury>();
  for (const id of Object.keys(TIERS)) {
    const t = new LedgerTreasury(
      db,
      join(config.MONEY_JOURNAL_DIR, `${id}.ndjson`),
      terms.version,
      log,
    );
    await t.recover();
    treasuries.set(id, t);
  }
  const pendingAll = (): bigint =>
    [...treasuries.values()].reduce((s, t) => s + t.pendingTotal(), 0n);

  const timers = [
    ...(ownerPayouts
      ? [
          setInterval(
            () =>
              void ownerPayouts
                ?.run()
                .then((r) =>
                  log.info({ result: r.drawn ? 'queued' : r.reason }, 'owner payout pass'),
                )
                .catch((e: unknown) => log.error({ err: e }, 'owner payout loop')),
            config.OWNER_DRAW_INTERVAL_MS,
          ),
        ]
      : []),
    setInterval(
      () =>
        void deposits
          .processPending()
          .then(() => loops.mark('deposits'))
          .catch((e: unknown) => log.error({ err: e }, 'deposits loop')),
      3000,
    ),
    setInterval(
      () =>
        void outbox
          .process()
          .then(() => loops.mark('outbox'))
          .catch((e: unknown) => log.error({ err: e }, 'outbox loop')),
      3000,
    ),
    setInterval(
      () => void custody.run().catch((e: unknown) => log.error({ err: e }, 'custody loop')),
      config.SWEEP_INTERVAL_MS,
    ),
  ];

  return {
    db,
    wsLimiter: limiter('ws', config.RL_WS_CONNECT_PER_MIN),
    registerRoutes: (f) =>
      registerApi(f, {
        config,
        db,
        terms,
        deposits,
        custody,
        limiters: {
          auth: limiter('auth', config.RL_AUTH_PER_MIN),
          depositAddr: limiter('depaddr', config.RL_DEPOSIT_ADDR_PER_MIN),
          withdraw: limiter('withdraw', config.RL_WITHDRAW_PER_MIN),
          dm: limiter('dm', 20), // direct messages per minute per sender
        },
        withdrawals,
        leaderboard,
        log,
        security,
        status: { price, loops, startedAt },
        ...(google ? { google } : {}),
      }),
    resolveAccount: async (cookieHeader) => {
      const acc = await resolveSession(db, parseCookie(cookieHeader, SESSION_COOKIE));
      if (!acc) return null;
      const skin = skinById(await equippedSkin(db, acc.accountId))?.wireId ?? 0;
      return { key: `acct:${acc.accountId.toString()}`, name: acc.displayName, skin };
    },
    treasuryFor: (tierId) => {
      const t = treasuries.get(tierId);
      if (!t) throw new Error(`no treasury for tier ${tierId}`);
      return t;
    },
    alerts,
    recordLife: (accountId, l) => {
      void recordLife(db, accountId, l).catch((err: unknown) =>
        log.warn({ err }, 'recordLife failed'),
      );
    },
    watchArenas: (arenas) => {
      // The ledger's in_play liability (shared by all tiers) must equal the value in
      // every paid arena plus settlements journaled but not yet posted. Checked once a minute.
      let strikes = 0;
      timers.push(
        setInterval(() => {
          alertUnposted(treasuries, alerts, 60_000);
          void (async () => {
            if (arenas.some((a) => a.pendingEntryCount() > 0)) return;
            const book = -(await balanceOf(db, L.inPlay));
            const game = arenas.reduce((s, a) => s + a.valueInPlay(), 0n) + pendingAll();
            strikes = book === game ? 0 : strikes + 1;
            if (strikes >= 2)
              alerts.raise('book_game_mismatch', 'in_play', { bookCents: book, gameCents: game });
          })().catch((e: unknown) => log.error({ err: e }, 'reconcile loop'));
        }, 60_000),
      );
    },
    stop: async () => {
      for (const t of timers) clearInterval(t);
      for (const t of treasuries.values()) await t.flush();
      price.stop();
      // Let in-flight passes finish their current transaction before closing the pool.
      await Promise.allSettled([deposits.processPending(), outbox.process()]);
      redis?.disconnect();
      await db.end();
    },
  };
}
