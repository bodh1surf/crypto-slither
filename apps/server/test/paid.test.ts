/**
 * Phase 5 money paths end to end against a real Postgres and a fake chain:
 * stake entry, cashout (full/partial/cancel/death), rake, gold expiry,
 * server-fault refunds, journal replay, withdrawals, and the 10-cycle
 * deposit -> play -> cashout -> withdraw acceptance run.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CASHOUT_RECLICK_COOLDOWN_TICKS,
  CASHOUT_TICKS,
  LAMPORTS_PER_SOL,
  ORB_LIFETIME_TICKS,
  TIERS,
  createBody,
  type ServerControl,
} from '@arena/shared';
import { LogAlertSink } from '../src/alerts.js';
import { tx, type Db } from '../src/db/db.js';
import { Arena, type Snake } from '../src/game/arena.js';
import { ArenaStateStore } from '../src/game/arenaState.js';
import { LedgerTreasury, alertUnposted } from '../src/game/treasury.js';
import {
  L,
  balanceOf,
  ensurePlayerAccount,
  playerBalanceCents,
  postEntry,
  trialBalance,
} from '../src/ledger/ledger.js';
import { SessionManager, type Player } from '../src/net/sessions.js';
import { FixedPriceSource, PriceFeed } from '../src/price/price.js';
import { Custody, custodyPostings } from '../src/solana/custody.js';
import { DepositService } from '../src/solana/deposits.js';
import { DerivedKeyStore } from '../src/solana/keystore.js';
import { ChainOutbox } from '../src/solana/outbox.js';
import { WithdrawalService } from '../src/solana/withdrawals.js';
import { freshDb } from './db-helpers.js';
import { FakeChain } from './fake-chain.js';
import { FakeConn, silentLog } from './helpers.js';

const PRICE = 150_000_000n; // $150/SOL
let db: Db;
let drop: () => Promise<void>;
let dir: string;
let clock = Date.now();
const price = new PriceFeed(
  new FixedPriceSource(PRICE, () => clock),
  60_000,
  silentLog,
  () => clock,
);
const keystore = new DerivedKeyStore(randomBytes(32));
const hotAddress = keystore.hotKeypair().publicKey.toBase58();
const TERMS_VERSION = 1;

beforeAll(async () => {
  ({ db, drop } = await freshDb());
  dir = mkdtempSync(join(tmpdir(), 'paid-'));
  await price.refresh();
  await db.query(
    `INSERT INTO terms_versions (version, content_hash) VALUES (1, 'h') ON CONFLICT DO NOTHING`,
  );
});
afterAll(async () => {
  await drop();
  rmSync(dir, { recursive: true, force: true });
});

const until = async (fn: () => boolean | Promise<boolean>, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
};

async function newAccount(fundCents = 0n, terms = true): Promise<bigint> {
  const r = await db.query<{ id: bigint }>(
    `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip)
     VALUES ($1, 'x', 'p' || substr(md5($1), 1, 10), '127.0.0.1', now(), '127.0.0.1') RETURNING id`,
    [`${randomUUID()}@test.local`],
  );
  const id = r.rows[0]!.id;
  await ensurePlayerAccount(db, id);
  if (terms) {
    await db.query(
      `INSERT INTO terms_acceptances (account_id, version, content_hash, ip) VALUES ($1, 1, 'h', '127.0.0.1')`,
      [id.toString()],
    );
  }
  if (fundCents > 0n) {
    await tx(db, (t) =>
      postEntry(t, {
        kind: 'test_fund',
        correlationId: randomUUID(),
        postings: [
          { code: L.fxUsd, currency: 'USD', amount: fundCents },
          { code: L.player(id), currency: 'USD', amount: -fundCents },
        ],
      }),
    );
  }
  return id;
}

/** `journal` and `stateDir` let two "processes" share a money journal and a state file. */
function setup(opts: { journal?: string; stateDir?: string } = {}) {
  const treasury = new LedgerTreasury(
    db,
    opts.journal ?? join(dir, `${randomUUID()}.ndjson`),
    TERMS_VERSION,
    silentLog,
  );
  const alerts = new LogAlertSink(silentLog, undefined, 0);
  const sessions = new SessionManager();
  const store = opts.stateDir ? new ArenaStateStore(opts.stateDir, 'usd1', treasury) : null;
  const arena: Arena = new Arena({
    id: 'usd1',
    seed: 5,
    log: silentLog,
    paid: true,
    treasury,
    onSuspicious: (k, d) => alerts.raise('suspicious_play', k, d),
    ...(store ? { saveState: () => store.save(arena, false) } : {}),
  });
  const join_ = (accountId: bigint | null): { player: Player; conn: FakeConn } => {
    const conn = new FakeConn();
    const { player } = sessions.attach(
      conn,
      'p',
      undefined,
      accountId === null ? undefined : `acct:${accountId.toString()}`,
    );
    arena.join(player, false);
    return { player, conn };
  };
  return { arena, treasury, alerts, store, join: join_ };
}

async function enter(arena: Arena, player: Player): Promise<Snake> {
  arena.control(player, { t: 'respawn' });
  await until(() => [...arena.snakes.values()].some((s) => s.player === player));
  const sn = [...arena.snakes.values()].find((s) => s.player === player)!;
  // Park it safely in the middle, protected from the wall, for deterministic tests.
  sn.motion.points = createBody(0, 0, 0, 100);
  sn.protectedUntil = Number.MAX_SAFE_INTEGER;
  return sn;
}

const inPlayCents = async (): Promise<bigint> => -(await balanceOf(db, L.inPlay));
const last = <T extends ServerControl['t']>(c: FakeConn, t: T) => c.last(t);

describe('paid entry', () => {
  it('debits the stake into play and spawns with that value', async () => {
    const { arena, join } = setup();
    const a = await newAccount(500n);
    const { player } = join(a);
    const before = await inPlayCents();
    const sn = await enter(arena, player);
    expect(sn.value).toBe(TIERS.usd1.stake);
    expect(await playerBalanceCents(db, a)).toBe(400n);
    expect(await inPlayCents()).toBe(before + 100n);
  });

  it('rejects guests, insufficient balances, and players who have not accepted the current Terms', async () => {
    const { arena, join } = setup();
    const guest = join(null);
    arena.control(guest.player, { t: 'respawn' });
    expect(last(guest.conn, 'entryRejected')?.reason).toBe('sign_in_required');
    const poor = join(await newAccount(99n));
    arena.control(poor.player, { t: 'respawn' });
    await until(() => last(poor.conn, 'entryRejected') !== undefined);
    expect(last(poor.conn, 'entryRejected')?.reason).toBe('insufficient_balance');
    const noTerms = join(await newAccount(500n, false));
    arena.control(noTerms.player, { t: 'respawn' });
    await until(() => last(noTerms.conn, 'entryRejected') !== undefined);
    expect(last(noTerms.conn, 'entryRejected')?.reason).toBe('terms_required');
  });

  it('a double respawn click debits only one stake', async () => {
    const { arena, join } = setup();
    const a = await newAccount(500n);
    const { player } = join(a);
    arena.control(player, { t: 'respawn' });
    arena.control(player, { t: 'respawn' });
    await until(() => arena.snakes.size === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(await playerBalanceCents(db, a)).toBe(400n);
  });
});

describe('cashout', () => {
  it('completes after 3 seconds alive: 10% rake, net to balance, snake leaves without spilling', async () => {
    const { arena, treasury, join } = setup();
    const a = await newAccount(100n);
    const { player, conn } = join(a);
    const sn = await enter(arena, player);
    sn.value = 800n as typeof sn.value; // collected gold (moved from other snakes in play)
    // Keep the arena value equal to the ledger: fund in_play for the extra 700 as if from orbs.
    await tx(db, (t) =>
      postEntry(t, {
        kind: 'test_inplay',
        correlationId: randomUUID(),
        postings: [
          { code: L.fxUsd, currency: 'USD', amount: 700n },
          { code: L.inPlay, currency: 'USD', amount: -700n },
        ],
      }),
    );
    arena.control(player, { t: 'cashout' });
    expect(last(conn, 'cashoutStarted')).toBeDefined();
    for (let i = 0; i < CASHOUT_TICKS - 1; i++) arena.tick();
    expect(arena.snakes.has(sn.id)).toBe(true); // still counting down, still playing
    arena.tick();
    expect(arena.snakes.has(sn.id)).toBe(false);
    expect(last(conn, 'cashedOut')).toEqual({
      t: 'cashedOut',
      grossCents: '800',
      rakeCents: '80',
      netCents: '720',
      remainingCents: '0',
    });
    expect(arena.audit().inOrbs).toBe(0n); // no spill
    await treasury.flush();
    expect(await playerBalanceCents(db, a)).toBe(720n);
    expect(await balanceOf(db, L.rake)).toBeLessThanOrEqual(-80n);
    const tb = await trialBalance(db);
    expect(tb['USD']).toBe(0n);
  });

  it('death during the countdown loses everything: no settlement', async () => {
    const { arena, treasury, join } = setup();
    const a = await newAccount(100n);
    const { player, conn } = join(a);
    const sn = await enter(arena, player);
    arena.control(player, { t: 'cashout' });
    for (let i = 0; i < 10; i++) arena.tick();
    // Drive it into the wall mid-countdown.
    sn.protectedUntil = 0;
    sn.motion.points = createBody(arena.wall.radius + 50, 0, 0, 100);
    arena.tick();
    expect(last(conn, 'died')).toBeDefined();
    for (let i = 0; i < CASHOUT_TICKS; i++) arena.tick();
    expect(last(conn, 'cashedOut')).toBeUndefined();
    await treasury.flush();
    expect(await playerBalanceCents(db, a)).toBe(0n);
    expect(arena.audit().inOrbs).toBe(100n); // the stake spilled as gold
  });

  it('cancel works with a 1-second re-click cooldown', async () => {
    const { arena, join } = setup();
    const a = await newAccount(100n);
    const { player, conn } = join(a);
    await enter(arena, player);
    arena.control(player, { t: 'cashout' });
    arena.tick();
    arena.control(player, { t: 'cashoutCancel' });
    expect(last(conn, 'cashoutCancelled')).toBeDefined();
    arena.control(player, { t: 'cashout' });
    expect(last(conn, 'cashoutRejected')?.reason).toBe('cooldown');
    for (let i = 0; i < CASHOUT_RECLICK_COOLDOWN_TICKS; i++) arena.tick();
    conn.json = [];
    arena.control(player, { t: 'cashout' });
    expect(last(conn, 'cashoutStarted')).toBeDefined();
  });

  it('blocks cashouts below $0.50', async () => {
    const { arena, join } = setup();
    const { player, conn } = join(await newAccount(100n));
    const sn = await enter(arena, player);
    sn.value = 49n as typeof sn.value;
    arena.control(player, { t: 'cashout' });
    expect(last(conn, 'cashoutRejected')?.reason).toBe('below_minimum');
  });

  it('graceful shutdown credits everything a snake carried, with no fee', async () => {
    const { arena, treasury, join } = setup();
    const a = await newAccount(100n);
    const { player, conn } = join(a);
    const sn = await enter(arena, player);
    sn.value = 350n as typeof sn.value;
    await tx(db, (t) =>
      postEntry(t, {
        kind: 'test_inplay',
        correlationId: randomUUID(),
        postings: [
          { code: L.fxUsd, currency: 'USD', amount: 250n },
          { code: L.inPlay, currency: 'USD', amount: -250n },
        ],
      }),
    );
    arena.shutdown('SIGTERM');
    expect(last(conn, 'refunded')).toEqual({ t: 'refunded', cents: '350', reason: 'server_fault' });
    await treasury.flush();
    expect(await playerBalanceCents(db, a)).toBe(350n);
  });

  it('expired gold is booked to the house in the ledger', async () => {
    const { arena, treasury, join } = setup();
    const a = await newAccount(100n);
    const v = join(a);
    const sn = await enter(arena, v.player);
    sn.protectedUntil = 0;
    sn.motion.points = createBody(arena.wall.radius + 50, 0, 0, 100);
    arena.tick(); // dies: 100 spills as gold
    const before = await balanceOf(db, L.expiredGold);
    for (let i = 0; i < ORB_LIFETIME_TICKS + 1; i++) arena.tick();
    await treasury.flush();
    expect(await balanceOf(db, L.expiredGold)).toBe(before - 100n);
  });

  it('a crash refunds the snakes from the last snapshot exactly once, and restores gold', async () => {
    const stateDir = join(dir, 'state');
    const one = setup();
    const a = await newAccount(100n);
    const { player } = one.join(a);
    await enter(one.arena, player);
    new ArenaStateStore(stateDir, 'usd1').save(one.arena, false); // then "crash": no shutdown
    // Boot 1 and boot 2 both see the same crash snapshot only once.
    const two = setup();
    expect(
      new ArenaStateStore(stateDir, 'usd1').restore(two.arena, two.treasury).crashRefunds,
    ).toBe(1);
    await two.treasury.flush();
    const three = setup();
    expect(
      new ArenaStateStore(stateDir, 'usd1').restore(three.arena, three.treasury).crashRefunds,
    ).toBe(0);
    expect(await playerBalanceCents(db, a)).toBe(100n);
  });

  it('a crash right after a cashout never refunds the cashed-out value again', async () => {
    const shared = {
      journal: join(dir, `${randomUUID()}.ndjson`),
      stateDir: join(dir, randomUUID()),
    };
    const one = setup(shared);
    const a = await newAccount(100n);
    const b = await newAccount(100n);
    const pa = one.join(a);
    const sa = await enter(one.arena, pa.player);
    sa.value = 800n as typeof sa.value; // collected gold, funded in the ledger below
    await tx(db, (t) =>
      postEntry(t, {
        kind: 'test_inplay',
        correlationId: randomUUID(),
        postings: [
          { code: L.fxUsd, currency: 'USD', amount: 700n },
          { code: L.inPlay, currency: 'USD', amount: -700n },
        ],
      }),
    );
    one.store?.save(one.arena, false); // the periodic save: a holds 800
    // b enters after the periodic save; the post-entry save must still cover its stake.
    await enter(one.arena, one.join(b).player);
    one.arena.control(pa.player, { t: 'cashout' });
    for (let i = 0; i < CASHOUT_TICKS; i++) one.arena.tick();
    expect(last(pa.conn, 'cashedOut')?.netCents).toBe('720');
    await one.treasury.flush();
    // "Crash": no clean save. The next process replays the journal, then restores.
    const two = setup(shared);
    await two.treasury.recover();
    const r = two.store!.restore(two.arena, two.treasury);
    expect(r.crashRefunds).toBe(1); // b only
    await two.treasury.flush();
    expect(await playerBalanceCents(db, a)).toBe(720n); // the cashout, not 720 + 800
    expect(await playerBalanceCents(db, b)).toBe(100n); // stake back, no fee
  });

  it('a crash restore does not bring back gold whose expiry was already booked', async () => {
    const shared = {
      journal: join(dir, `${randomUUID()}.ndjson`),
      stateDir: join(dir, randomUUID()),
    };
    const one = setup(shared);
    const a = await newAccount(100n);
    const sn = await enter(one.arena, one.join(a).player);
    sn.protectedUntil = 0;
    sn.motion.points = createBody(one.arena.wall.radius + 50, 0, 0, 100);
    one.arena.tick(); // dies: 100 spills as gold
    one.store?.save(one.arena, false); // periodic save: the gold is on the ground
    for (let i = 0; i < ORB_LIFETIME_TICKS + 1; i++) one.arena.tick(); // expires, journaled
    await one.treasury.flush();
    const two = setup(shared);
    await two.treasury.recover();
    expect(two.store!.restore(two.arena, two.treasury).orbsCents).toBe(0n);
    expect(two.arena.audit().inOrbs).toBe(0n);
  });

  it('alerts when a journaled settlement stays unposted', async () => {
    let now = 1_000_000;
    const deadDb = { connect: () => Promise.reject(new Error('db down')) } as unknown as Db;
    const t = new LedgerTreasury(
      deadDb,
      join(dir, `${randomUUID()}.ndjson`),
      1,
      silentLog,
      () => now,
    );
    const alerts = new LogAlertSink(silentLog, undefined, 0);
    expect(t.oldestPendingMs()).toBeNull();
    t.record({
      kind: 'orb_expired',
      key: `expired:${randomUUID()}`,
      correlationId: randomUUID(),
      amount: '42',
      tick: 1,
    });
    now += 30_000;
    alertUnposted([['usd1', t]], alerts, 60_000);
    expect(alerts.raised).toHaveLength(0);
    now += 31_000;
    alertUnposted([['usd1', t]], alerts, 60_000);
    expect(alerts.raised[0]).toMatchObject({ kind: 'settlement_unposted', key: 'usd1' });
  });

  it('an unreadable state file is kept aside and the arena boots without it', async () => {
    const stateDir = join(dir, randomUUID());
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'usd1.json'), ''); // e.g. truncated by a power cut
    const one = setup();
    const r = new ArenaStateStore(stateDir, 'usd1').restore(one.arena, one.treasury);
    expect(r.crashRefunds).toBe(0);
    expect(r.corruptFile).toMatch(/usd1\.json\.corrupt-\d+$/);
    expect(existsSync(r.corruptFile!)).toBe(true);
    // A fresh, readable clean file replaces it.
    const again = new ArenaStateStore(stateDir, 'usd1').restore(setup().arena, one.treasury);
    expect(again.corruptFile).toBeUndefined();
  });

  it('the money journal is replayed on boot, and replays never double-post', async () => {
    const path = join(dir, 'replay.ndjson');
    const a = await newAccount();
    const t1 = new LedgerTreasury(db, path, 1, silentLog);
    // Journal an event but "crash" before it is posted: write it via a treasury whose DB is unreachable.
    const deadDb = { connect: () => Promise.reject(new Error('db down')) } as unknown as Db;
    const t0 = new LedgerTreasury(deadDb, path, 1, silentLog);
    t0.record({
      kind: 'fault_refund',
      key: `fault:${randomUUID()}`,
      correlationId: randomUUID(),
      accountId: a.toString(),
      amount: '123',
      tick: 1,
      snakeId: 1,
    });
    await tx(db, (t) =>
      postEntry(t, {
        kind: 'test_inplay',
        correlationId: randomUUID(),
        postings: [
          { code: L.fxUsd, currency: 'USD', amount: 123n },
          { code: L.inPlay, currency: 'USD', amount: -123n },
        ],
      }),
    );
    expect(await t1.recover()).toBe(1);
    expect(await playerBalanceCents(db, a)).toBe(123n);
    // The journal was rotated; a second boot replays nothing new.
    const t2 = new LedgerTreasury(db, path, 1, silentLog);
    expect(await t2.recover()).toBe(0);
    expect(await playerBalanceCents(db, a)).toBe(123n);
  });
});

/** Put SOL in the hot wallet on chain AND in the books (as an owner capital injection). */
async function fundHot(chain: FakeChain, lamportsAmt: bigint): Promise<void> {
  chain.balances.set(hotAddress, (chain.balances.get(hotAddress) ?? 0n) + lamportsAmt);
  await tx(db, (t) =>
    postEntry(t, {
      kind: 'test_capital',
      correlationId: randomUUID(),
      postings: [
        { code: L.hot, currency: 'SOL', amount: lamportsAmt },
        { code: L.fxSol, currency: 'SOL', amount: -lamportsAmt },
      ],
    }),
  );
}

describe('withdrawals', () => {
  const chain = new FakeChain();
  const alerts = new LogAlertSink(silentLog, undefined, 0);
  const svc = (
    limits: Partial<ConstructorParameters<typeof WithdrawalService>[0]['limits']> = {},
  ) =>
    new WithdrawalService({
      db,
      chain,
      price,
      log: silentLog,
      hotAddress,
      limits: {
        minCents: 100n,
        maxPerDay: 5,
        maxCentsPerDay: 100_000n,
        requirePlayAfterDeposit: false,
        ...limits,
      },
    });
  const outbox = () =>
    new ChainOutbox({
      db,
      chain,
      alerts,
      log: silentLog,
      settlementPostings: custodyPostings,
      onFailed: (row) => svc().onTransferFailed(row),
      signerFor: async () => keystore.hotKeypair(),
    });
  const dest = () => keystore.depositKeypair(900_000 + randomInt(1000)).publicKey.toBase58();

  it('converts at the fresh price, deducts the network fee, and pays out through the outbox', async () => {
    await fundHot(chain, 10n * LAMPORTS_PER_SOL);
    const a = await newAccount(15_000n); // $150
    const to = dest();
    const r = await svc().request(
      a,
      { amountCents: 15_000n, toAddress: to, clientKey: randomUUID() },
      '127.0.0.1',
    );
    expect(r).toMatchObject({ ok: true, lamportsSent: (LAMPORTS_PER_SOL - 5000n).toString() });
    expect(await playerBalanceCents(db, a)).toBe(0n);
    const ob = outbox();
    await ob.process();
    await ob.process();
    expect(chain.balances.get(to)).toBe(LAMPORTS_PER_SOL - 5000n);
    const hist = await svc().history(a);
    expect(hist[0]).toMatchObject({ status: 'paid' });
    expect(hist[0]?.signature).toBeTruthy();
    expect((await svc().payoutFeed()).some((p) => p.signature === hist[0]?.signature)).toBe(true);
    expect((await trialBalance(db))['SOL']).toBe(0n);
  });

  it('is idempotent on the client key (a double-submit pays once)', async () => {
    const a = await newAccount(1000n);
    const key = randomUUID();
    const to = dest();
    const [x, y] = await Promise.all([
      svc().request(a, { amountCents: 500n, toAddress: to, clientKey: key }, '127.0.0.1'),
      svc().request(a, { amountCents: 500n, toAddress: to, clientKey: key }, '127.0.0.1'),
    ]);
    expect(x.ok && y.ok).toBe(true);
    expect(await playerBalanceCents(db, a)).toBe(500n);
    expect(
      (await db.query('SELECT 1 FROM withdrawals WHERE account_id = $1', [a.toString()])).rowCount,
    ).toBe(1);
  });

  it('refuses stale prices, bad or own addresses, small amounts, and overdrafts', async () => {
    const a = await newAccount(1000n);
    const req = (over: Partial<{ amountCents: bigint; toAddress: string }>) =>
      svc().request(
        a,
        { amountCents: 500n, toAddress: dest(), clientKey: randomUUID(), ...over },
        '127.0.0.1',
      );
    expect(await req({ toAddress: 'not-an-address' })).toEqual({
      ok: false,
      error: 'invalid_address',
    });
    expect(await req({ toAddress: hotAddress })).toEqual({ ok: false, error: 'own_address' });
    expect(await req({ amountCents: 99n })).toEqual({ ok: false, error: 'below_minimum' });
    expect(await req({ amountCents: 5000n })).toEqual({ ok: false, error: 'insufficient_balance' });
    clock += 120_000;
    expect(await req({})).toEqual({ ok: false, error: 'price_stale' });
    await price.refresh();
  });

  it('requires a paid game after a deposit (anti cycling), and enforces daily limits', async () => {
    const a = await newAccount(5000n);
    // A credited deposit with no game since.
    const addr = keystore.depositKeypair(800_000 + randomInt(1000)).publicKey.toBase58();
    await db.query(
      `INSERT INTO deposit_addresses (account_id, address, derivation_index) VALUES ($1, $2, nextval('deposit_derivation_seq'))`,
      [a.toString(), addr],
    );
    await db.query(
      `INSERT INTO deposits (signature, address, account_id, amount_lamports, status, correlation_id, credited_at) VALUES ($1, $2, $3, 1, 'credited', $4, now())`,
      [FakeChain.sig(), addr, a.toString(), randomUUID()],
    );
    expect(
      await svc({ requirePlayAfterDeposit: true }).request(
        a,
        { amountCents: 500n, toAddress: dest(), clientKey: randomUUID() },
        '127.0.0.1',
      ),
    ).toEqual({ ok: false, error: 'play_required' });
    const limited = svc({ maxPerDay: 1 });
    expect(
      (
        await limited.request(
          a,
          { amountCents: 200n, toAddress: dest(), clientKey: randomUUID() },
          '127.0.0.1',
        )
      ).ok,
    ).toBe(true);
    expect(
      await limited.request(
        a,
        { amountCents: 200n, toAddress: dest(), clientKey: randomUUID() },
        '127.0.0.1',
      ),
    ).toEqual({ ok: false, error: 'daily_count_limit' });
  });

  it('does not sign when the hot wallet cannot pay, and refunds in full if the transfer fails on chain', async () => {
    const a = await newAccount(1500n);
    const ob = outbox();
    await ob.process(); // drain anything earlier tests left
    const parked = chain.balances.get(hotAddress) ?? 0n;
    chain.balances.set(hotAddress, 0n);
    const r = await svc().request(
      a,
      { amountCents: 1500n, toAddress: dest(), clientKey: randomUUID() },
      '127.0.0.1',
    );
    expect(r.ok).toBe(true);
    await ob.process();
    expect(alerts.raised.some((x) => x.kind === 'hot_insufficient')).toBe(true);
    const status = async () =>
      (
        await db.query<{ status: string }>(
          `SELECT t.status FROM withdrawals w JOIN chain_transfers t ON t.id = w.transfer_id WHERE w.account_id = $1`,
          [a.toString()],
        )
      ).rows[0]?.status;
    expect(await status()).toBe('pending');
    chain.balances.set(hotAddress, parked);
    chain.mode = 'fail';
    await ob.process();
    await ob.process();
    chain.mode = 'land';
    expect(await status()).toBe('failed');
    expect(await playerBalanceCents(db, a)).toBe(1500n);
    expect((await trialBalance(db))['SOL']).toBe(0n);
  });

  it('settles a withdrawal against what it reserved, even when the fee estimate changes', async () => {
    const ob = outbox();
    await ob.process(); // settle anything earlier tests left
    await ob.process();
    const pendingBefore = await balanceOf(db, L.withdrawalsPending);
    const a = await newAccount(1500n);
    chain.fee = 10_000n; // estimate and actual fee both 10,000 lamports this time
    try {
      const r = await svc().request(
        a,
        { amountCents: 1500n, toAddress: dest(), clientKey: randomUUID() },
        '127.0.0.1',
      );
      expect(r.ok).toBe(true);
      await ob.process();
      await ob.process();
    } finally {
      chain.fee = 5000n;
    }
    expect(await balanceOf(db, L.withdrawalsPending)).toBe(pendingBefore); // nothing stranded
    expect((await trialBalance(db))['SOL']).toBe(0n);
  });

  it('signs only what the hot wallet can pay after in-flight sends and its rent reserve', async () => {
    const ob = outbox();
    await ob.process(); // settle anything earlier tests left
    await ob.process();
    const parked = chain.balances.get(hotAddress) ?? 0n;
    const a = await newAccount(30_000n); // $300 = 2 SOL
    const sent = LAMPORTS_PER_SOL - 5000n; // each $150 withdrawal sends 1 SOL minus the fee
    // Enough for one withdrawal plus the rent reserve, not for two.
    chain.balances.set(hotAddress, LAMPORTS_PER_SOL + chain.rentMin + 1000n);
    const req = () =>
      svc().request(
        a,
        { amountCents: 15_000n, toAddress: dest(), clientKey: randomUUID() },
        '127.0.0.1',
      );
    const [r1, r2] = [await req(), await req()];
    const statusOf = async (r: Awaited<ReturnType<typeof req>>) =>
      (
        await db.query<{ status: string }>(
          `SELECT t.status FROM withdrawals w JOIN chain_transfers t ON t.id = w.transfer_id WHERE w.id = $1`,
          [r.ok ? r.id : '0'],
        )
      ).rows[0]?.status;
    alerts.raised.length = 0;
    chain.mode = 'drop'; // the first send is in flight: not yet visible in the balance
    await ob.process();
    chain.mode = 'land';
    expect(await statusOf(r1)).toBe('broadcast');
    expect(await statusOf(r2)).toBe('pending'); // waits instead of failing on chain
    expect(alerts.raised.some((x) => x.kind === 'hot_insufficient')).toBe(true);
    // The first lands. What is left is below one send plus the rent reserve, so the second still waits.
    await ob.process();
    await ob.process();
    expect(await statusOf(r1)).toBe('settled');
    expect(chain.balances.get(hotAddress)).toBe(chain.rentMin + 1000n);
    expect(await statusOf(r2)).toBe('pending');
    // A top-up from cold lets it through.
    chain.balances.set(hotAddress, (chain.balances.get(hotAddress) ?? 0n) + sent + 5000n);
    await ob.process();
    await ob.process();
    expect(await statusOf(r2)).toBe('settled');
    expect(chain.balances.get(hotAddress)).toBe(chain.rentMin + 1000n);
    chain.balances.set(hotAddress, parked);
  });
});

describe('acceptance: 10 consecutive deposit -> play -> cashout -> withdraw cycles, no manual steps', () => {
  it('runs clean on the fake chain with reserves >= 1.0 and a zero trial balance', async () => {
    const chain = new FakeChain();
    const alerts = new LogAlertSink(silentLog, undefined, 0);
    const deposits = new DepositService({
      db,
      chain,
      keystore,
      price,
      registrar: { add: async () => {} },
      alerts,
      log: silentLog,
      minDepositLamports: 10_000_000n,
    });
    const withdrawals = new WithdrawalService({
      db,
      chain,
      price,
      log: silentLog,
      hotAddress,
      limits: {
        minCents: 100n,
        maxPerDay: 100,
        maxCentsPerDay: 10_000_000n,
        requirePlayAfterDeposit: true,
      },
    });
    const ob = new ChainOutbox({
      db,
      chain,
      alerts,
      log: silentLog,
      settlementPostings: custodyPostings,
      onFailed: (row) => withdrawals.onTransferFailed(row),
      signerFor: async (address) => {
        if (address === hotAddress) return keystore.hotKeypair();
        const r = await db.query<{ derivation_index: number }>(
          'SELECT derivation_index FROM deposit_addresses WHERE address = $1',
          [address],
        );
        return keystore.depositKeypair(r.rows[0]!.derivation_index);
      },
    });
    const custody = new Custody({
      db,
      chain,
      keystore,
      price,
      alerts,
      log: silentLog,
      cfg: {
        sweepThresholdLamports: 20_000_000n,
        hotMaxLiabilityBps: 2000n,
        coldAddress: undefined,
      },
    });
    // The book's hot balance from earlier tests must exist on this fresh fake chain too.
    chain.balances.set(hotAddress, await balanceOf(db, L.hot));
    const { arena, treasury, join } = setup();

    for (let cycle = 1; cycle <= 10; cycle++) {
      const a = await newAccount();
      const { address } = await deposits.getOrCreateAddress(a);
      // 1. Deposit 0.02 SOL ($3.00), reported by webhook, credited at finalized.
      await deposits.enqueueSignatures([chain.deposit(address, 20_000_000n)]);
      await deposits.processPending();
      expect(await playerBalanceCents(db, a)).toBe(300n);
      // 2. Play: pay the $1 stake, win $1.50 of gold.
      const { player, conn } = join(a);
      const sn = await enter(arena, player);
      const other = join(await newAccount(100n));
      const victim = await enter(arena, other.player);
      victim.protectedUntil = 0;
      victim.motion.points = createBody(arena.wall.radius + 50, 0, 0, 100);
      arena.tick(); // victim dies, $1.00 spills
      const orbs = arena.exportOrbs();
      for (const o of orbs) {
        sn.motion.points = createBody(o.x, o.y, 0, 100);
        arena.tick();
      }
      expect(sn.value).toBe(200n);
      // 3. Cash out: $2.00 gross, $0.20 rake, $1.80 net.
      sn.motion.points = createBody(0, 0, 0, 100);
      arena.control(player, { t: 'cashout' });
      for (let i = 0; i < CASHOUT_TICKS; i++) arena.tick();
      expect(last(conn, 'cashedOut')).toMatchObject({ netCents: '180' });
      await treasury.flush();
      expect(await playerBalanceCents(db, a)).toBe(200n + 180n);
      // 4. Sweep deposits so the hot wallet can pay, then withdraw everything.
      await custody.run();
      await ob.process();
      await ob.process();
      const r = await withdrawals.request(
        a,
        { amountCents: 380n, toAddress: dest(), clientKey: randomUUID() },
        '127.0.0.1',
      );
      expect(r.ok).toBe(true);
      await ob.process();
      await ob.process();
      const hist = await withdrawals.history(a);
      expect(hist[0]?.status).toBe('paid');
      expect(await playerBalanceCents(db, a)).toBe(0n);
    }
    const tb = await trialBalance(db);
    expect(tb['USD']).toBe(0n);
    expect(tb['SOL']).toBe(0n);
    const reserves = await custody.reserves();
    expect(BigInt(reserves.ratioBps ?? '0')).toBeGreaterThanOrEqual(10000n);
    expect(
      alerts.raised.filter((x) => x.kind === 'transfer_failed' || x.kind === 'reserves_low'),
    ).toEqual([]);
  });

  function dest(): string {
    return keystore.depositKeypair(700_000 + randomInt(10_000)).publicKey.toBase58();
  }
});
