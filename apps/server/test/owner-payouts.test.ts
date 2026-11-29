import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LAMPORTS_PER_SOL } from '@arena/shared';
import { LogAlertSink } from '../src/alerts.js';
import { loadConfig } from '../src/config.js';
import { tx, type Db } from '../src/db/db.js';
import {
  L,
  balanceOf,
  ensurePlayerAccount,
  postEntry,
  trialBalance,
} from '../src/ledger/ledger.js';
import { FixedPriceSource, PriceFeed } from '../src/price/price.js';
import { custodyPostings } from '../src/solana/custody.js';
import { DerivedKeyStore } from '../src/solana/keystore.js';
import { ChainOutbox } from '../src/solana/outbox.js';
import { OwnerPayouts } from '../src/solana/ownerPayouts.js';
import { freshDb } from './db-helpers.js';
import { FakeChain } from './fake-chain.js';
import { silentLog } from './helpers.js';

const PRICE = 150_000_000n; // $150/SOL
let db: Db;
let drop: () => Promise<void>;
const keystore = new DerivedKeyStore(randomBytes(32));
const hot = keystore.hotKeypair().publicKey.toBase58();
const owner = keystore.depositKeypair(999_999).publicKey.toBase58();
const price = new PriceFeed(new FixedPriceSource(PRICE), 60_000, silentLog);
const chain = new FakeChain();

beforeAll(async () => {
  ({ db, drop } = await freshDb());
  await price.refresh();
});
afterAll(async () => {
  await drop();
});

const post = (postings: { code: string; currency: 'USD' | 'SOL'; amount: bigint }[]) =>
  tx(db, (t) => postEntry(t, { kind: 'test', correlationId: randomUUID(), postings }));

/** SOL in the hot wallet, on chain and in the books. */
async function fundHot(lam: bigint): Promise<void> {
  chain.balances.set(hot, (chain.balances.get(hot) ?? 0n) + lam);
  await post([
    { code: L.hot, currency: 'SOL', amount: lam },
    { code: L.fxSol, currency: 'SOL', amount: -lam },
  ]);
}

/** Owe a player some dollars (backed by the SOL above). */
async function owePlayer(cents: bigint): Promise<void> {
  const r = await db.query<{ id: bigint }>(
    `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip)
     VALUES ($1, 'x', 'p' || substr(md5($1), 1, 10), '127.0.0.1', now(), '127.0.0.1') RETURNING id`,
    [`${randomUUID()}@t.local`],
  );
  await ensurePlayerAccount(db, r.rows[0]!.id);
  await post([
    { code: L.fxUsd, currency: 'USD', amount: cents },
    { code: L.player(r.rows[0]!.id), currency: 'USD', amount: -cents },
  ]);
}

async function earnRake(cents: bigint): Promise<void> {
  await post([
    { code: L.inPlay, currency: 'USD', amount: cents },
    { code: L.rake, currency: 'USD', amount: -cents },
  ]);
  await post([
    { code: L.fxUsd, currency: 'USD', amount: cents },
    { code: L.inPlay, currency: 'USD', amount: -cents },
  ]);
}

function service() {
  return new OwnerPayouts({
    db,
    price,
    log: silentLog,
    cfg: { address: owner, hotAddress: hot, minCents: 1000n, reserveBps: 10500n },
  });
}
function outbox() {
  return new ChainOutbox({
    db,
    chain,
    alerts: new LogAlertSink(silentLog, undefined, 0),
    log: silentLog,
    settlementPostings: custodyPostings,
    onFailed: (row) => service().onTransferFailed(row),
    signerFor: async () => keystore.hotKeypair(),
  });
}

describe('owner payouts', () => {
  it('pays earned revenue to the owner wallet, never taking reserves below 1.05', async () => {
    await fundHot(10n * LAMPORTS_PER_SOL); // $1,500 held
    await owePlayer(100_000n); // $1,000 owed to players
    await earnRake(50_000n); // $500 of rake earned
    const p = service();
    expect(await p.available()).toBe(50_000n);
    const r = await p.run();
    expect(r.drawn).toBe(true);
    // Headroom: $1,500 - 1.05 x $1,000 = $450 (minus a cent of rounding): less than the $500 earned.
    if (r.drawn) expect(r.cents).toBe(44_999n);
    const ob = outbox();
    await ob.process();
    await ob.process();
    expect(chain.balances.get(owner)).toBe((44_999n * 10_000_000_000_000n) / PRICE);
    const res = await p.run(); // reserves are now at the floor
    expect(res).toEqual({ drawn: false, reason: 'reserves' });
    expect(await p.available()).toBe(50_000n - 44_999n);
    const tb = await trialBalance(db);
    expect(tb['USD']).toBe(0n);
    expect(tb['SOL']).toBe(0n);
  });

  it('only one payout at a time; stale prices and tiny amounts are skipped', async () => {
    await fundHot(10n * LAMPORTS_PER_SOL);
    await earnRake(500n);
    const ob = outbox();
    chain.mode = 'drop';
    const first = await service().run();
    expect(first.drawn).toBe(true);
    await ob.process();
    expect(await service().run()).toEqual({ drawn: false, reason: 'in_flight' });
    chain.mode = 'land';
    await ob.process();
    await ob.process();
    expect(await service().run()).toEqual({ drawn: false, reason: 'nothing_available' });
    await earnRake(5n);
    expect(await service().run()).toEqual({ drawn: false, reason: 'below_minimum' });
    const stale = new OwnerPayouts({
      db,
      price: new PriceFeed(new FixedPriceSource(PRICE, () => 0), 1000, silentLog),
      log: silentLog,
      cfg: { address: owner, hotAddress: hot, minCents: 1n, reserveBps: 10500n },
    });
    expect(await stale.run()).toEqual({ drawn: false, reason: 'price_stale' });
  });

  it('a payout that fails on chain is reversed, so the revenue can be drawn again', async () => {
    await earnRake(20_000n);
    const before = await service().available();
    chain.mode = 'fail';
    const r = await service().run();
    expect(r.drawn).toBe(true);
    const ob = outbox();
    await ob.process();
    await ob.process();
    chain.mode = 'land';
    expect(await service().available()).toBe(before);
    expect(await balanceOf(db, L.ownerDrawPending)).toBe(0n);
  });

  it('two passes at once, in one process or in two, queue exactly one payout', async () => {
    const ob = outbox();
    await ob.process(); // settle anything earlier tests left
    await ob.process();
    await fundHot(20n * LAMPORTS_PER_SOL);
    await earnRake(50_000n);
    const svc = service();
    const same = await Promise.all([svc.run(), svc.run()]); // one process
    expect(same.filter((r) => r.drawn)).toHaveLength(1);
    await ob.process();
    await ob.process();
    await earnRake(50_000n);
    const two = await Promise.all([service().run(), service().run()]); // two processes
    expect(two.filter((r) => r.drawn)).toHaveLength(1);
    expect(two.find((r) => !r.drawn)).toMatchObject({ reason: 'in_flight' });
    await ob.process();
    await ob.process();
    expect(await balanceOf(db, L.ownerDrawPending)).toBe(0n);
  });
});

describe('mainnet operator guard', () => {
  it('refuses mainnet without a company name and address', () => {
    const base = {
      SOLANA_CLUSTER: 'mainnet',
      FLAG_MAINNET: 'true',
      PRICE_SOURCE: 'hermes',
      MAIL_PROVIDER: 'resend',
      MAIL_API_KEY: 're_test',
      MAIL_FROM: 'Snake Arena <no-reply@mail.snake.test>',
      PUBLIC_BASE_URL: 'https://play.example.com',
    };
    expect(() => loadConfig(base)).toThrow(/COMPANY_NAME and COMPANY_ADDRESS/);
    expect(() =>
      loadConfig({ ...base, COMPANY_NAME: 'X Ltd', COMPANY_ADDRESS: '1 Street' }),
    ).not.toThrow();
  });

  it('owner payouts need an address', () => {
    expect(() => loadConfig({ FLAG_OWNER_DRAWS: 'true' })).toThrow(/OWNER_PAYOUT_ADDRESS/);
  });
});
