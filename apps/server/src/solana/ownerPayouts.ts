/**
 * Owner payouts: house revenue (rake, expired gold, cosmetics) sent as SOL to
 * the owner's wallet (OWNER_PAYOUT_ADDRESS), behind FLAG_OWNER_DRAWS.
 *
 * Each pass, at most one payout:
 *   available = revenue earned - revenue already drawn
 *   headroom  = cash held - OWNER_DRAW_RESERVE_BPS x (everything owed), so a
 *               payout can never take reserves below 1.05 (default)
 *   amount    = min(available, headroom), skipped below OWNER_DRAW_MIN_CENTS
 * Converted at a fresh price only (none if stale), booked to
 * equity:owner_draws and sent through the chain outbox like a withdrawal.
 * A transfer that fails for good is reversed so the revenue can be drawn again.
 */
import { randomUUID } from 'node:crypto';
import {
  cents,
  centsToLamportsFloor,
  lamports,
  lamportsToCentsFloor,
  mulDivFloor,
} from '@arena/shared';
import { tx, type Db, type Queryable } from '../db/db.js';
import { L, balanceOf, postEntry, reservesSnapshot } from '../ledger/ledger.js';
import type { Logger } from '../logger.js';
import type { PriceFeed } from '../price/price.js';
import { ChainOutbox, type TransferRow } from './outbox.js';

export interface OwnerPayoutConfig {
  address: string;
  hotAddress: string;
  minCents: bigint;
  /** Reserves that must remain after a payout, in basis points of liabilities (10500 = 1.05). */
  reserveBps: bigint;
}

export type DrawResult =
  | { drawn: true; cents: bigint; lamports: bigint; correlationId: string }
  | {
      drawn: false;
      reason: 'in_flight' | 'price_stale' | 'nothing_available' | 'below_minimum' | 'reserves';
    };

export class OwnerPayouts {
  private running = false;

  constructor(
    private readonly d: { db: Db; price: PriceFeed; log: Logger; cfg: OwnerPayoutConfig },
  ) {}

  /** Revenue earned minus revenue already paid out, in cents. */
  async available(q: Queryable = this.d.db): Promise<bigint> {
    const earned =
      -(await balanceOf(q, L.rake)) -
      (await balanceOf(q, L.expiredGold)) -
      (await balanceOf(q, L.cosmetics));
    const drawn = await balanceOf(q, L.ownerDraws);
    return earned - drawn;
  }

  /**
   * One payout pass. Never two at once: passes in this process are serialised, and every
   * check (nothing in flight, revenue available, reserves headroom) runs inside the same
   * SERIALIZABLE transaction that books the draw, so even two processes cannot both draw.
   */
  async run(): Promise<DrawResult> {
    if (this.running) return { drawn: false, reason: 'in_flight' };
    this.running = true;
    try {
      return await this.runOnce();
    } finally {
      this.running = false;
    }
  }

  private async runOnce(): Promise<DrawResult> {
    const { cfg } = this.d;
    const correlationId = randomUUID();
    const res = await tx(this.d.db, async (t): Promise<DrawResult> => {
      const open = await t.query(
        `SELECT 1 FROM chain_transfers WHERE kind = 'owner_draw' AND status IN ('pending','signed','broadcast','confirmed')`,
      );
      if (open.rowCount) return { drawn: false, reason: 'in_flight' };
      const q = this.d.price.fresh();
      if (!q) return { drawn: false, reason: 'price_stale' };

      const available = await this.available(t);
      if (available <= 0n) return { drawn: false, reason: 'nothing_available' };
      const r = await reservesSnapshot(t);
      const cashUsd = lamportsToCentsFloor(
        lamports(r.cashLamports > 0n ? r.cashLamports : 0n),
        q.price,
      );
      const owedUsd =
        r.liabilitiesCents +
        lamportsToCentsFloor(
          lamports(r.liabilitiesLamports > 0n ? r.liabilitiesLamports : 0n),
          q.price,
        );
      // Round the required reserve UP so the floor never lets reserves dip below the target.
      const required = mulDivFloor(owedUsd, cfg.reserveBps, 10000n) + 1n;
      const headroom = cashUsd - required;
      const amount = available < headroom ? available : headroom;
      if (amount <= 0n) return { drawn: false, reason: 'reserves' };
      if (amount < cfg.minCents) return { drawn: false, reason: 'below_minimum' };
      const lam = centsToLamportsFloor(cents(amount), q.price);
      if (lam <= 0n) return { drawn: false, reason: 'below_minimum' };

      await postEntry(t, {
        kind: 'owner_draw',
        correlationId,
        idempotencyKey: `owner-draw:${correlationId}`,
        memo: {
          cents: amount,
          lamports: lam,
          to: cfg.address,
          priceMicroUsd: q.price,
          priceSource: q.source,
        },
        postings: [
          { code: L.ownerDraws, currency: 'USD', amount },
          { code: L.fxUsd, currency: 'USD', amount: -amount },
          { code: L.fxSol, currency: 'SOL', amount: lam },
          { code: L.ownerDrawPending, currency: 'SOL', amount: -lam },
        ],
      });
      await ChainOutbox.enqueue(t, {
        kind: 'owner_draw',
        idempotencyKey: `owner-draw:${correlationId}`,
        correlationId,
        from: cfg.hotAddress,
        to: cfg.address,
        lamports: lam,
      });
      this.d.log.info(
        {
          correlationId,
          cents: amount.toString(),
          lamports: lam.toString(),
          priceMicroUsd: q.price.toString(),
          to: cfg.address,
        },
        'owner payout queued (conversion)',
      );
      return { drawn: true, cents: amount, lamports: lam, correlationId };
    });
    return res;
  }

  /** Outbox hook: an owner payout that can never be sent is reversed. */
  async onTransferFailed(row: TransferRow): Promise<void> {
    if (row.kind !== 'owner_draw') return;
    const e = await this.d.db.query<{ memo: { cents: string; lamports: string } }>(
      `SELECT memo FROM journal_entries WHERE idempotency_key = $1`,
      [`owner-draw:${row.correlation_id}`],
    );
    const memo = e.rows[0]?.memo;
    if (!memo) return;
    const usd = BigInt(memo.cents);
    const lam = BigInt(memo.lamports);
    await tx(this.d.db, (t) =>
      postEntry(t, {
        kind: 'owner_draw_reversal',
        correlationId: row.correlation_id,
        idempotencyKey: `owner-draw-reversal:${row.correlation_id}`,
        memo: { transfer: row.id },
        postings: [
          { code: L.ownerDrawPending, currency: 'SOL', amount: lam },
          { code: L.fxSol, currency: 'SOL', amount: -lam },
          { code: L.fxUsd, currency: 'USD', amount: usd },
          { code: L.ownerDraws, currency: 'USD', amount: -usd },
        ],
      }),
    );
    this.d.log.warn({ correlationId: row.correlation_id }, 'owner payout failed and was reversed');
  }
}
