import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LAMPORTS_PER_SOL } from '@arena/shared';
import { LogAlertSink } from '../src/alerts.js';
import type { Db } from '../src/db/db.js';
import {
  L,
  balanceOf,
  ensurePlayerAccount,
  playerBalanceCents,
  reservesSnapshot,
  trialBalance,
} from '../src/ledger/ledger.js';
import { FixedPriceSource, PriceFeed, pythToMicroUsd } from '../src/price/price.js';
import { Custody, custodyPostings } from '../src/solana/custody.js';
import { DepositService, extractSignatures } from '../src/solana/deposits.js';
import { DerivedKeyStore } from '../src/solana/keystore.js';
import { ChainOutbox } from '../src/solana/outbox.js';
import { freshDb } from './db-helpers.js';
import { FakeChain } from './fake-chain.js';
import { silentLog } from './helpers.js';

const PRICE = 150_000_000n; // $150.00 per SOL in micro-USD
const MIN = 10_000_000n; // 0.01 SOL

let db: Db;
let drop: () => Promise<void>;
let clock = Date.now();
let priceFeed: PriceFeed;
let chain: FakeChain;
let alerts: LogAlertSink;
let deposits: DepositService;
let keystore: DerivedKeyStore;

beforeAll(async () => {
  ({ db, drop } = await freshDb());
  keystore = new DerivedKeyStore(randomBytes(32));
});
afterAll(async () => {
  await drop();
});

beforeEach(async () => {
  clock = Date.now();
  // Price published "now"; feed staleness uses the controllable clock.
  priceFeed = new PriceFeed(
    new FixedPriceSource(PRICE, () => clock),
    60_000,
    silentLog,
    () => clock,
  );
  await priceFeed.refresh();
  chain = new FakeChain();
  alerts = new LogAlertSink(silentLog, undefined, 0);
  deposits = new DepositService({
    db,
    chain,
    keystore,
    price: priceFeed,
    registrar: { add: async () => {} },
    alerts,
    log: silentLog,
    minDepositLamports: MIN,
  });
});

async function newAccount(): Promise<bigint> {
  const r = await db.query<{ id: bigint }>(
    `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip)
     VALUES ($1, 'x', 'p' || substr(md5($1), 1, 10), '127.0.0.1', now(), '127.0.0.1') RETURNING id`,
    [`${randomUUID()}@test.local`],
  );
  await ensurePlayerAccount(db, r.rows[0]!.id);
  return r.rows[0]!.id;
}

describe('price', () => {
  it('converts Pyth integer price + exponent to micro-USD without floats', () => {
    expect(pythToMicroUsd('15012345678', -8)).toBe(150_123_456n); // $150.12345678 -> floor to micro
    expect(pythToMicroUsd('15', 2)).toBe(1_500_000_000n);
  });

  it('reports stale prices as unusable', async () => {
    expect(priceFeed.fresh()).not.toBeNull();
    clock += 61_000;
    expect(priceFeed.fresh()).toBeNull();
    expect(priceFeed.latest()).not.toBeNull();
  });
});

describe('deposit addresses', () => {
  it('are per-account, stable, and derived from the keystore', async () => {
    const a = await newAccount();
    const first = await deposits.getOrCreateAddress(a);
    const again = await deposits.getOrCreateAddress(a);
    expect(again.address).toBe(first.address);
    const b = await deposits.getOrCreateAddress(await newAccount());
    expect(b.address).not.toBe(first.address);
    const idx = (
      await db.query<{ derivation_index: number }>(
        'SELECT derivation_index FROM deposit_addresses WHERE address = $1',
        [first.address],
      )
    ).rows[0]!.derivation_index;
    expect(keystore.depositKeypair(idx).publicKey.toBase58()).toBe(first.address);
  });
});

describe('deposits', () => {
  it('credit once at finalized, converting at the fresh price (floored)', async () => {
    const a = await newAccount();
    const { address } = await deposits.getOrCreateAddress(a);
    const sig = chain.deposit(address, LAMPORTS_PER_SOL / 3n); // 0.333333333 SOL at $150 = $49.99999995
    await deposits.enqueueSignatures([sig]);
    await deposits.processPending();
    expect(await playerBalanceCents(db, a)).toBe(4999n);
    // Webhook replays (including concurrently) never credit twice.
    await deposits.enqueueSignatures([sig]);
    await Promise.all([
      deposits.processSignature(sig),
      deposits.processSignature(sig),
      deposits.processPending(),
    ]);
    expect(await playerBalanceCents(db, a)).toBe(4999n);
    const row = (
      await db.query<{ status: string; price_micro_usd: bigint }>(
        'SELECT status, price_micro_usd FROM deposits WHERE signature = $1',
        [sig],
      )
    ).rows[0]!;
    expect(row.status).toBe('credited');
    expect(row.price_micro_usd).toBe(PRICE);
  });

  it('waits for finalization: an unknown signature stays queued and credits later', async () => {
    const a = await newAccount();
    const { address } = await deposits.getOrCreateAddress(a);
    const sig = FakeChain.sig();
    await deposits.enqueueSignatures([sig]);
    await deposits.processPending();
    expect(await playerBalanceCents(db, a)).toBe(0n);
    expect(
      (await db.query('SELECT 1 FROM pending_signatures WHERE signature = $1', [sig])).rowCount,
    ).toBe(1);
    // Now it finalizes.
    chain.balances.set(address, LAMPORTS_PER_SOL);
    chain.txs.set(sig, {
      ok: true,
      tx: { slot: 1n, fee: 5000n, deltas: new Map([[address, LAMPORTS_PER_SOL]]) },
    });
    await deposits.processPending();
    expect(await playerBalanceCents(db, a)).toBe(15000n);
    expect(
      (await db.query('SELECT 1 FROM pending_signatures WHERE signature = $1', [sig])).rowCount,
    ).toBe(0);
  });

  it('does not credit below the minimum, but books the SOL and alerts', async () => {
    const a = await newAccount();
    const { address } = await deposits.getOrCreateAddress(a);
    const before = await balanceOf(db, L.unclaimedDeposits);
    const owedBefore = (await reservesSnapshot(db)).liabilitiesLamports;
    const sig = chain.deposit(address, MIN - 1n);
    await deposits.processSignature(sig);
    expect(await playerBalanceCents(db, a)).toBe(0n);
    expect(await balanceOf(db, L.unclaimedDeposits)).toBe(before - (MIN - 1n));
    // Refundable on request, so reserves count it as owed, not as house money.
    expect((await reservesSnapshot(db)).liabilitiesLamports).toBe(owedBefore + (MIN - 1n));
    expect(alerts.raised.some((x) => x.kind === 'below_minimum_deposit')).toBe(true);
  });

  it('queues the credit when the price is stale, and credits when it is fresh again', async () => {
    const a = await newAccount();
    const { address } = await deposits.getOrCreateAddress(a);
    clock += 120_000; // price now stale
    const sig = chain.deposit(address, LAMPORTS_PER_SOL);
    await deposits.processSignature(sig);
    expect(await playerBalanceCents(db, a)).toBe(0n);
    expect(
      (
        await db.query<{ status: string }>('SELECT status FROM deposits WHERE signature = $1', [
          sig,
        ])
      ).rows[0]!.status,
    ).toBe('pending_price');
    await priceFeed.refresh(); // fresh quote at the new clock
    await deposits.processPending();
    expect(await playerBalanceCents(db, a)).toBe(15000n);
  });

  it('ignores failed transactions and transfers to addresses we do not own', async () => {
    const a = await newAccount();
    await deposits.getOrCreateAddress(a);
    const failed = FakeChain.sig();
    chain.txs.set(failed, { ok: false, tx: { slot: 1n, fee: 5000n, deltas: new Map() } });
    expect(await deposits.processSignature(failed)).toBe(true);
    const foreign = chain.deposit('SomeoneElse111111111111111111111111111111111', LAMPORTS_PER_SOL);
    expect(await deposits.processSignature(foreign)).toBe(true);
    expect(await playerBalanceCents(db, a)).toBe(0n);
  });

  it('extracts signatures from Helius payloads and drops junk', () => {
    const s = FakeChain.sig();
    expect(
      extractSignatures([
        { signature: s },
        { transaction: { signatures: [s] } },
        { signature: 'x' },
        7,
      ]),
    ).toEqual([s]);
  });
});

describe('outbox and custody', () => {
  function makeOutbox() {
    return new ChainOutbox({
      db,
      chain,
      alerts,
      log: silentLog,
      settlementPostings: custodyPostings,
      signerFor: async (address) => {
        if (address === keystore.hotKeypair().publicKey.toBase58()) return keystore.hotKeypair();
        const r = await db.query<{ derivation_index: number }>(
          'SELECT derivation_index FROM deposit_addresses WHERE address = $1',
          [address],
        );
        return keystore.depositKeypair(r.rows[0]!.derivation_index);
      },
    });
  }
  function makeCustody(coldAddress?: string) {
    return new Custody({
      db,
      chain,
      keystore,
      price: priceFeed,
      alerts,
      log: silentLog,
      cfg: { sweepThresholdLamports: 20_000_000n, hotMaxLiabilityBps: 2000n, coldAddress },
    });
  }

  async function fundedAddress(lamports: bigint): Promise<string> {
    const a = await newAccount();
    const { address } = await deposits.getOrCreateAddress(a);
    await deposits.processSignature(chain.deposit(address, lamports));
    return address;
  }

  it('sweeps a deposit address to hot and settles the ledger exactly once', async () => {
    const address = await fundedAddress(LAMPORTS_PER_SOL);
    const custody = makeCustody();
    const outbox = makeOutbox();
    const hotBefore = await balanceOf(db, L.hot);
    await custody.run();
    await outbox.process(); // sign + broadcast; lands immediately; then next pass settles
    await outbox.process();
    await outbox.process();
    const row = (
      await db.query<{ status: string; fee_lamports: bigint }>(
        `SELECT status, fee_lamports FROM chain_transfers WHERE from_address = $1`,
        [address],
      )
    ).rows[0]!;
    expect(row.status).toBe('settled');
    expect(await chain.getBalance(address)).toBe(0n);
    expect(await balanceOf(db, L.hot)).toBe(hotBefore + LAMPORTS_PER_SOL - 5000n);
    const tb = await trialBalance(db);
    expect(tb['SOL']).toBe(0n);
    expect(tb['USD']).toBe(0n);
    // A second custody pass does not sweep again (nothing left).
    await custody.run();
    expect(
      (await db.query(`SELECT 1 FROM chain_transfers WHERE from_address = $1`, [address])).rowCount,
    ).toBe(1);
  });

  it('never sweeps SOL it has not recorded (missed webhook): backfills, credits, then sweeps', async () => {
    const a = await newAccount();
    const { address } = await deposits.getOrCreateAddress(a);
    await deposits.processSignature(chain.deposit(address, 30_000_000n)); // webhook delivered
    chain.deposit(address, 50_000_000n); // webhook never arrives
    const custody = new Custody({
      db,
      chain,
      keystore,
      price: priceFeed,
      alerts,
      log: silentLog,
      cfg: {
        sweepThresholdLamports: 20_000_000n,
        hotMaxLiabilityBps: 2000n,
        coldAddress: undefined,
      },
      backfill: (sigs) => deposits.enqueueSignatures(sigs),
      unrecordedAlertMs: 0,
    });
    const sweeps = async () =>
      (
        await db.query<{ amount_lamports: bigint }>(
          `SELECT amount_lamports FROM chain_transfers WHERE from_address = $1`,
          [address],
        )
      ).rows;
    await custody.run();
    expect(await sweeps()).toHaveLength(0); // the unrecorded 0.05 SOL is not moved
    expect(alerts.raised.some((x) => x.kind === 'deposit_unrecorded' && x.key === address)).toBe(
      true,
    );
    await deposits.processPending(); // the backfilled signature is credited
    expect(await playerBalanceCents(db, a)).toBe(450n + 750n);
    await custody.run();
    expect((await sweeps()).map((r) => r.amount_lamports)).toEqual([80_000_000n - 5000n]);
  });

  it('after a crash between sign and broadcast, rebroadcasts the same bytes, never a new tx', async () => {
    const address = await fundedAddress(LAMPORTS_PER_SOL);
    await makeCustody().run();
    // Simulate: signed and persisted, process died before broadcast.
    chain.mode = 'drop';
    const outbox = makeOutbox();
    await outbox.process();
    const first = (
      await db.query<{ signature: string }>(
        `SELECT signature FROM chain_transfers WHERE from_address = $1`,
        [address],
      )
    ).rows[0]!.signature;
    chain.mode = 'land';
    await outbox.process(); // not found, still valid -> rebroadcast same signature
    await outbox.process(); // confirmed + settled
    const row = (
      await db.query<{ status: string; signature: string; prior_signatures: string[] }>(
        `SELECT status, signature, prior_signatures FROM chain_transfers WHERE from_address = $1`,
        [address],
      )
    ).rows[0]!;
    expect(row.signature).toBe(first);
    expect(row.prior_signatures).toEqual([]);
    expect(row.status).toBe('settled');
    expect(chain.landed.filter((s) => s === first)).toHaveLength(1);
  });

  it('re-signs only after the old signature is proven expired', async () => {
    const address = await fundedAddress(LAMPORTS_PER_SOL);
    await makeCustody().run();
    chain.mode = 'drop';
    const outbox = makeOutbox();
    await outbox.process();
    await outbox.process(); // still within validity: no new signature
    let row = (
      await db.query<{ status: string; prior_signatures: string[]; attempts: number }>(
        `SELECT status, prior_signatures, attempts FROM chain_transfers WHERE from_address = $1`,
        [address],
      )
    ).rows[0]!;
    expect(row.attempts).toBe(1);
    chain.height += 1000n; // blockhash expired
    await outbox.process(); // proven dead -> back to pending
    row = (
      await db.query(
        `SELECT status, prior_signatures, attempts FROM chain_transfers WHERE from_address = $1`,
        [address],
      )
    ).rows[0] as typeof row;
    expect(row.status).toBe('pending');
    expect(row.prior_signatures).toHaveLength(1);
    chain.mode = 'land';
    await outbox.process();
    await outbox.process();
    row = (
      await db.query(
        `SELECT status, prior_signatures, attempts FROM chain_transfers WHERE from_address = $1`,
        [address],
      )
    ).rows[0] as typeof row;
    expect(row.status).toBe('settled');
    expect(chain.landed).toHaveLength(1);
  });

  it('an on-chain failure marks the transfer failed, alerts, and books only the fee it cost', async () => {
    const address = await fundedAddress(LAMPORTS_PER_SOL);
    await makeCustody().run();
    chain.mode = 'fail';
    const outbox = makeOutbox();
    const hotBefore = await balanceOf(db, L.hot);
    const custodyBefore = await balanceOf(db, L.custodyDeposits);
    const feesBefore = await balanceOf(db, L.networkFees);
    await outbox.process();
    await outbox.process();
    await outbox.process(); // a failed row is never processed (or booked) again
    chain.mode = 'land';
    const row = (
      await db.query<{ status: string; fee_lamports: bigint }>(
        `SELECT status, fee_lamports FROM chain_transfers WHERE from_address = $1`,
        [address],
      )
    ).rows[0]!;
    expect(row.status).toBe('failed');
    expect(row.fee_lamports).toBe(5000n);
    expect(alerts.raised.some((a) => a.kind === 'transfer_failed')).toBe(true);
    expect(await balanceOf(db, L.hot)).toBe(hotBefore); // nothing arrived
    // The deposit address paid the fee on chain, and the books say so.
    expect(await chain.getBalance(address)).toBe(LAMPORTS_PER_SOL - 5000n);
    expect(await balanceOf(db, L.custodyDeposits)).toBe(custodyBefore - 5000n);
    expect(await balanceOf(db, L.networkFees)).toBe(feesBefore + 5000n);
    expect((await trialBalance(db))['SOL']).toBe(0n);
  });

  it('moves hot funds above 20% of liabilities to cold, or alerts if no cold wallet is set', async () => {
    // Each test has a fresh fake chain: give the hot wallet the balance the book says it has.
    const hotAddr = keystore.hotKeypair().publicKey.toBase58();
    chain.balances.set(hotAddr, await balanceOf(db, L.hot));
    const outbox = makeOutbox();
    await fundedAddress(10n * LAMPORTS_PER_SOL);
    await makeCustody().run();
    await outbox.process();
    await outbox.process();
    await makeCustody().run();
    expect(alerts.raised.some((a) => a.kind === 'hot_over_cap')).toBe(true);
    const cold = 'Co1dWa11et1111111111111111111111111111111111';
    await makeCustody(cold).run();
    const t = (
      await db.query<{ amount_lamports: bigint }>(
        `SELECT amount_lamports FROM chain_transfers WHERE kind = 'hot_to_cold'`,
      )
    ).rows[0];
    expect(t).toBeDefined();
    await outbox.process();
    await outbox.process();
    const r = await makeCustody(cold).reserves();
    const { liabilitiesCents } = r;
    const hotCents = ((await balanceOf(db, L.hot)) * PRICE) / 10_000_000_000_000n;
    expect(hotCents <= (BigInt(liabilitiesCents) * 2000n) / 10000n).toBe(true);
  });

  it('alerts when reserves fall below 0.9', async () => {
    // Owe a player more than we hold (simulates a loss of funds).
    const a = await newAccount();
    const { tx } = await import('../src/db/db.js');
    const { postEntry } = await import('../src/ledger/ledger.js');
    await tx(db, (t) =>
      postEntry(t, {
        kind: 'test_liability',
        correlationId: randomUUID(),
        postings: [
          { code: L.fxUsd, currency: 'USD', amount: 100_000_000n },
          { code: L.player(a), currency: 'USD', amount: -100_000_000n },
        ],
      }),
    );
    await makeCustody().run();
    expect(alerts.raised.some((x) => x.kind === 'reserves_low')).toBe(true);
  });
});
