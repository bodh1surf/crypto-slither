/**
 * Custody controls:
 *  - Sweep deposit addresses into the hot wallet once they hold at least the
 *    threshold.
 *  - Keep the hot wallet at or below HOT_WALLET_MAX_LIABILITY_BPS of total
 *    liabilities; the excess goes to the cold wallet (public address only).
 *  - Raise alerts on: reserves ratio below 0.9, hot wallet over cap with no
 *    cold wallet configured, book vs chain balance mismatch, sudden hot drain.
 */
import { randomUUID } from 'node:crypto';
import {
  cents,
  centsToLamportsFloor,
  lamports,
  lamportsToCentsFloor,
  mulDivFloor,
} from '@arena/shared';
import type { AlertSink } from '../alerts.js';
import type { Db } from '../db/db.js';
import { L, balanceOf, reservesSnapshot, type PostingInput } from '../ledger/ledger.js';
import type { Logger } from '../logger.js';
import type { PriceFeed } from '../price/price.js';
import { BASE_FEE_LAMPORTS, type Chain } from './chain.js';
import type { KeyStore } from './keystore.js';
import { ChainOutbox, type TransferRow } from './outbox.js';

export interface CustodyConfig {
  sweepThresholdLamports: bigint;
  hotMaxLiabilityBps: bigint;
  coldAddress: string | undefined;
}

/**
 * Ledger postings for each kind of finalized transfer. Fee is paid by the source.
 * `failed`: the transfer landed with an on-chain error, so only the fee left the source.
 */
export function custodyPostings(row: TransferRow, fee: bigint, failed = false): PostingInput[] {
  const amt = row.amount_lamports;
  const feeLegs: PostingInput[] =
    fee > 0n ? [{ code: L.networkFees, currency: 'SOL', amount: fee }] : [];
  if (failed) {
    const source = row.kind === 'sweep_to_hot' ? L.custodyDeposits : L.hot;
    return fee > 0n ? [...feeLegs, { code: source, currency: 'SOL', amount: -fee }] : [];
  }
  switch (row.kind) {
    case 'sweep_to_hot':
      return [
        { code: L.hot, currency: 'SOL', amount: amt },
        ...feeLegs,
        { code: L.custodyDeposits, currency: 'SOL', amount: -(amt + fee) },
      ];
    case 'hot_to_cold':
      return [
        { code: L.cold, currency: 'SOL', amount: amt },
        ...feeLegs,
        { code: L.hot, currency: 'SOL', amount: -(amt + fee) },
      ];
    case 'owner_draw':
      // The house pays the network fee on its own payouts.
      return [
        { code: L.ownerDrawPending, currency: 'SOL', amount: amt },
        ...feeLegs,
        { code: L.hot, currency: 'SOL', amount: -(amt + fee) },
      ];
    case 'withdrawal': {
      // The player bore the estimated fee (sent = reserved - estimate). Any
      // difference between estimated and actual fee is a house expense (or saving).
      const reserved = row.reserved_lamports ?? amt + BASE_FEE_LAMPORTS;
      const legs: PostingInput[] = [
        { code: L.withdrawalsPending, currency: 'SOL', amount: reserved },
        { code: L.hot, currency: 'SOL', amount: -(amt + fee) },
      ];
      const diff = fee - (reserved - amt);
      if (diff !== 0n) legs.push({ code: L.networkFees, currency: 'SOL', amount: diff });
      return legs;
    }
  }
}

export interface ReservesView {
  cashLamports: string;
  cashUsdCents: string | null;
  liabilitiesCents: string;
  pendingWithdrawalLamports: string;
  /** cash / liabilities in basis points (10000 = 1.0). null when nothing is owed or no fresh price. */
  ratioBps: string | null;
  priceMicroUsd: string | null;
  pricePublishTimeMs: number | null;
  hotWalletAddress: string;
}

export class Custody {
  private lastHotChain: bigint | null = null;
  /** Deposit addresses holding SOL we have not recorded, and since when. */
  private readonly unrecordedSince = new Map<string, number>();

  constructor(
    private readonly d: {
      db: Db;
      chain: Chain;
      keystore: KeyStore;
      price: PriceFeed;
      alerts: AlertSink;
      log: Logger;
      cfg: CustodyConfig;
      /** Queue signatures for deposit processing (missed-webhook backfill). */
      backfill?: (signatures: string[]) => Promise<void>;
      /** Alert when an address still holds unrecorded SOL after this long. Default 10 minutes. */
      unrecordedAlertMs?: number;
      now?: () => number;
    },
  ) {}

  get hotAddress(): string {
    return this.d.keystore.hotKeypair().publicKey.toBase58();
  }

  async reserves(): Promise<ReservesView> {
    const r = await reservesSnapshot(this.d.db);
    const q = this.d.price.fresh();
    if (r.cashLamports < 0n) {
      this.d.alerts.raise('book_chain_mismatch', 'negative-cash', { cashLamports: r.cashLamports });
    }
    const cashSafe = r.cashLamports > 0n ? r.cashLamports : 0n;
    const cashUsd = q ? lamportsToCentsFloor(lamports(cashSafe), q.price) : null;
    const solLiabSafe = r.liabilitiesLamports > 0n ? r.liabilitiesLamports : 0n;
    // Pending withdrawals are owed in SOL; value them at the same price.
    const solLiabUsd = q ? lamportsToCentsFloor(lamports(solLiabSafe), q.price) : 0n;
    const totalLiab = r.liabilitiesCents + solLiabUsd;
    const ratio =
      cashUsd !== null && totalLiab > 0n ? mulDivFloor(cashUsd, 10000n, totalLiab) : null;
    return {
      cashLamports: r.cashLamports.toString(),
      cashUsdCents: cashUsd?.toString() ?? null,
      liabilitiesCents: totalLiab.toString(),
      pendingWithdrawalLamports: r.liabilitiesLamports.toString(),
      ratioBps: ratio?.toString() ?? null,
      priceMicroUsd: q?.price.toString() ?? null,
      pricePublishTimeMs: q?.publishTimeMs ?? null,
      hotWalletAddress: this.hotAddress,
    };
  }

  /** One custody pass: enqueue sweeps, rebalance hot->cold, check reserves and book/chain agreement. */
  async run(): Promise<void> {
    await this.enqueueSweeps();
    await this.rebalanceHot();
    await this.checkReserves();
    await this.checkHotAgainstChain();
  }

  private async enqueueSweeps(): Promise<void> {
    const addrs = await this.d.db.query<{ address: string }>(
      `SELECT a.address FROM deposit_addresses a
        WHERE NOT EXISTS (SELECT 1 FROM chain_transfers t WHERE t.from_address = a.address
                            AND t.status IN ('pending', 'signed', 'broadcast', 'confirmed'))
          AND EXISTS (SELECT 1 FROM deposits d WHERE d.address = a.address)`,
    );
    const fee = this.d.chain.transferFee();
    for (const { address } of addrs.rows) {
      const bal = await this.d.chain.getBalance(address);
      // Never move SOL we have not recorded as a deposit: it would leave the address
      // uncredited (a missed webhook). Look its signatures up and wait for the credit.
      if (bal > (await this.bookedAt(address))) {
        await this.onUnrecorded(address, bal);
        continue;
      }
      this.unrecordedSince.delete(address);
      if (bal < this.d.cfg.sweepThresholdLamports || bal <= fee) continue;
      const amount = bal - fee; // empty the address; the source pays the fee
      const correlationId = randomUUID();
      const added = await ChainOutbox.enqueue(this.d.db, {
        kind: 'sweep_to_hot',
        idempotencyKey: `sweep:${address}:${bal.toString()}:${Math.floor(Date.now() / 3_600_000)}`,
        correlationId,
        from: address,
        to: this.hotAddress,
        lamports: amount,
      });
      if (added)
        this.d.log.info({ correlationId, address, lamports: amount.toString() }, 'sweep enqueued');
    }
  }

  /**
   * Lamports the books expect at a deposit address: every recorded deposit (credited,
   * price-pending or below the minimum) minus what sweeps took out (amount + fee when
   * settled; just the fee when a sweep failed on chain).
   */
  private async bookedAt(address: string): Promise<bigint> {
    const r = await this.d.db.query<{ booked: bigint }>(
      `SELECT ((SELECT COALESCE(sum(amount_lamports), 0) FROM deposits WHERE address = $1)
             - (SELECT COALESCE(sum(CASE WHEN status = 'settled' THEN amount_lamports ELSE 0 END
                                    + COALESCE(fee_lamports, 0)), 0)
                  FROM chain_transfers
                 WHERE from_address = $1 AND kind = 'sweep_to_hot' AND status IN ('settled', 'failed'))
             )::NUMERIC(30,0) AS booked`,
      [address],
    );
    return r.rows[0]?.booked ?? 0n;
  }

  private async onUnrecorded(address: string, chainLamports: bigint): Promise<void> {
    const now = (this.d.now ?? Date.now)();
    const since = this.unrecordedSince.get(address) ?? now;
    this.unrecordedSince.set(address, since);
    if (this.d.backfill) {
      try {
        await this.d.backfill(await this.d.chain.recentSignatures(address, 50));
      } catch (err) {
        this.d.log.warn({ address, err: (err as Error).message }, 'deposit backfill failed');
      }
    }
    if (now - since >= (this.d.unrecordedAlertMs ?? 600_000)) {
      this.d.alerts.raise('deposit_unrecorded', address, {
        chainLamports,
        bookedLamports: await this.bookedAt(address),
        sinceMs: now - since,
      });
    }
  }

  private async rebalanceHot(): Promise<void> {
    const q = this.d.price.fresh();
    if (!q) return;
    const { liabilitiesCents, liabilitiesLamports } = await reservesSnapshot(this.d.db);
    const hot = await balanceOf(this.d.db, L.hot);
    const capCents = mulDivFloor(liabilitiesCents, this.d.cfg.hotMaxLiabilityBps, 10000n);
    // Never move out SOL already promised to queued withdrawals.
    const capLamports = centsToLamportsFloor(cents(capCents), q.price) + liabilitiesLamports;
    if (hot <= capLamports) return;
    if (!this.d.cfg.coldAddress) {
      this.d.alerts.raise('hot_over_cap', 'no-cold-wallet', { hotLamports: hot, capLamports });
      return;
    }
    const open = await this.d.db.query(
      `SELECT 1 FROM chain_transfers WHERE kind = 'hot_to_cold' AND status IN ('pending','signed','broadcast','confirmed')`,
    );
    if (open.rowCount) return;
    // Move enough to bring the hot wallet down to 80% of the cap, never below its rent reserve.
    const rent = await this.d.chain.rentExemptMinimum();
    const eighty = mulDivFloor(capLamports, 8n, 10n);
    const target = eighty > rent ? eighty : rent;
    const amount = hot - target - this.d.chain.transferFee();
    if (amount <= 0n) return;
    const correlationId = randomUUID();
    await ChainOutbox.enqueue(this.d.db, {
      kind: 'hot_to_cold',
      idempotencyKey: `hot-to-cold:${correlationId}`,
      correlationId,
      from: this.hotAddress,
      to: this.d.cfg.coldAddress,
      lamports: amount,
    });
    this.d.log.info({ correlationId, lamports: amount.toString() }, 'hot->cold enqueued');
  }

  private async checkReserves(): Promise<void> {
    const r = await this.reserves();
    if (r.ratioBps !== null && BigInt(r.ratioBps) < 9000n) {
      this.d.alerts.raise('reserves_low', 'ratio', { ...r });
    }
  }

  /** Book (ledger) hot balance must match the chain, allowing for in-flight transfers. */
  private async checkHotAgainstChain(): Promise<void> {
    const inflight = await this.d.db.query(
      `SELECT 1 FROM chain_transfers WHERE (from_address = $1 OR to_address = $1)
          AND status IN ('signed','broadcast','confirmed')`,
      [this.hotAddress],
    );
    if (inflight.rowCount) return;
    const chainBal = await this.d.chain.getBalance(this.hotAddress);
    const book = await balanceOf(this.d.db, L.hot);
    if (chainBal < book) {
      this.d.alerts.raise('book_chain_mismatch', 'hot', {
        chainLamports: chainBal,
        bookLamports: book,
      });
    }
    if (this.lastHotChain !== null && this.lastHotChain > 0n && chainBal * 2n < this.lastHotChain) {
      this.d.alerts.raise('hot_drain', 'hot', { previous: this.lastHotChain, now: chainBal });
    }
    this.lastHotChain = chainBal;
  }
}
