/**
 * Withdrawals: a player's USD balance paid out as SOL from the hot wallet.
 *
 * Request (one SERIALIZABLE transaction, idempotent per (account, client key)):
 *   - checks: valid on-curve destination that is not ours, minimum amount,
 *     fresh price (never convert at a stale rate), balance, daily velocity
 *     limits, and (safeguard) at least one paid game since the last deposit
 *   - converts at the fresh price (floored), deducts the network fee from the
 *     amount sent, and books:  USD player -> fx,  SOL fx -> withdrawals_pending
 *   - enqueues the transfer in the chain outbox (persist-before-broadcast)
 * Settlement happens when the outbox confirms the transfer at finalized.
 * If the outbox marks it failed, the request is reversed in full.
 */
import { randomUUID } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { cents, centsToLamportsFloor, lamports } from '@arena/shared';
import type { Db } from '../db/db.js';
import { tx } from '../db/db.js';
import { L, playerBalanceCents, postEntry } from '../ledger/ledger.js';
import type { Logger } from '../logger.js';
import type { PriceFeed } from '../price/price.js';
import type { Chain } from './chain.js';
import { ChainOutbox, type TransferRow } from './outbox.js';

export interface WithdrawalLimits {
  minCents: bigint;
  maxPerDay: number;
  maxCentsPerDay: bigint;
  requirePlayAfterDeposit: boolean;
  /**
   * Account safety: withdraw only to a saved address that was confirmed by email and
   * has passed its hold, and never while withdrawals are paused after a password or
   * 2FA change. On in production; some older tests turn it off.
   */
  securityHolds?: boolean;
}

export type WithdrawError =
  | 'invalid_address'
  | 'own_address'
  | 'below_minimum'
  | 'price_stale'
  | 'insufficient_balance'
  | 'daily_count_limit'
  | 'daily_amount_limit'
  | 'play_required'
  | 'invalid_key'
  | 'withdrawals_frozen'
  | 'address_not_saved'
  | 'address_unconfirmed'
  | 'address_on_hold';

export type WithdrawResult =
  | {
      ok: true;
      id: string;
      amountCents: string;
      lamportsSent: string;
      toAddress: string;
      duplicate: boolean;
    }
  | { ok: false; error: WithdrawError };

export class WithdrawError_ extends Error {
  constructor(readonly code: WithdrawError) {
    super(code);
  }
}

export function isValidDestination(addr: string): boolean {
  try {
    const pk = new PublicKey(addr);
    // Off-curve addresses are program-derived; SOL sent there may be unrecoverable.
    return pk.toBase58() === addr && PublicKey.isOnCurve(pk.toBytes());
  } catch {
    return false;
  }
}

export class WithdrawalService {
  constructor(
    private readonly d: {
      db: Db;
      chain: Chain;
      price: PriceFeed;
      log: Logger;
      hotAddress: string;
      limits: WithdrawalLimits;
    },
  ) {}

  async request(
    accountId: bigint,
    input: { amountCents: bigint; toAddress: string; clientKey: string },
    ip: string,
  ): Promise<WithdrawResult> {
    const { limits } = this.d;
    if (!/^[A-Za-z0-9-]{8,64}$/.test(input.clientKey)) return { ok: false, error: 'invalid_key' };

    // Idempotent replay: same client key returns the original request.
    const prior = await this.existing(accountId, input.clientKey);
    if (prior) return prior;

    if (!isValidDestination(input.toAddress)) return { ok: false, error: 'invalid_address' };
    if (input.toAddress === this.d.hotAddress) return { ok: false, error: 'own_address' };
    const ours = await this.d.db.query('SELECT 1 FROM deposit_addresses WHERE address = $1', [
      input.toAddress,
    ]);
    if (ours.rowCount) return { ok: false, error: 'own_address' };
    if (input.amountCents < limits.minCents) return { ok: false, error: 'below_minimum' };

    const quote = this.d.price.fresh();
    if (!quote) return { ok: false, error: 'price_stale' };
    const total = centsToLamportsFloor(cents(input.amountCents), quote.price);
    const fee = this.d.chain.transferFee();
    const sent = total - fee;
    if (sent <= 0n) return { ok: false, error: 'below_minimum' };

    const correlationId = randomUUID();
    try {
      const id = await tx(this.d.db, async (t) => {
        const again = await t.query(
          'SELECT 1 FROM withdrawals WHERE account_id = $1 AND client_key = $2',
          [accountId.toString(), input.clientKey],
        );
        if (again.rowCount) throw new WithdrawError_('invalid_key'); // raced with itself; caller re-reads

        const day = await t.query<{ n: bigint; s: bigint }>(
          `SELECT count(*)::INT8 AS n, COALESCE(sum(amount_cents), 0)::NUMERIC(30,0) AS s FROM withdrawals
            WHERE account_id = $1 AND refund_entry_id IS NULL AND created_at > now() - interval '24 hours'`,
          [accountId.toString()],
        );
        const dn = Number(day.rows[0]?.n ?? 0n);
        const ds = day.rows[0]?.s ?? 0n;
        if (dn >= limits.maxPerDay) throw new WithdrawError_('daily_count_limit');
        if (ds + input.amountCents > limits.maxCentsPerDay)
          throw new WithdrawError_('daily_amount_limit');

        if (limits.securityHolds) {
          const s = await t.query<{
            frozen: boolean;
            saved: boolean;
            confirmed: boolean;
            ready: boolean;
          }>(
            `SELECT COALESCE(a.withdrawals_frozen_until > now(), false) AS frozen,
                    w.id IS NOT NULL AS saved,
                    w.confirmed_at IS NOT NULL AS confirmed,
                    COALESCE(w.usable_after <= now(), false) AS ready
               FROM accounts a
               LEFT JOIN withdrawal_addresses w
                 ON w.account_id = a.id AND w.address = $2 AND w.removed_at IS NULL
              WHERE a.id = $1`,
            [accountId.toString(), input.toAddress],
          );
          const row = s.rows[0];
          if (!row || row.frozen) throw new WithdrawError_('withdrawals_frozen');
          if (!row.saved) throw new WithdrawError_('address_not_saved');
          if (!row.confirmed) throw new WithdrawError_('address_unconfirmed');
          if (!row.ready) throw new WithdrawError_('address_on_hold');
        }

        if (limits.requirePlayAfterDeposit) {
          const r = await t.query<{ ok: boolean }>(
            `SELECT NOT EXISTS (SELECT 1 FROM deposits WHERE account_id = $1 AND status = 'credited')
                 OR EXISTS (SELECT 1 FROM journal_entries j WHERE j.kind = 'stake' AND j.memo->>'accountId' = $1::text
                            AND j.created_at > (SELECT max(credited_at) FROM deposits WHERE account_id = $1 AND status = 'credited')) AS ok`,
            [accountId.toString()],
          );
          if (!r.rows[0]?.ok) throw new WithdrawError_('play_required');
        }

        if ((await playerBalanceCents(t, accountId)) < input.amountCents)
          throw new WithdrawError_('insufficient_balance');

        const entry = await postEntry(t, {
          kind: 'withdrawal_request',
          correlationId,
          idempotencyKey: `withdraw:${accountId.toString()}:${input.clientKey}`,
          memo: {
            accountId,
            amountCents: input.amountCents,
            lamportsTotal: total,
            lamportsSent: sent,
            fee,
            to: input.toAddress,
            priceMicroUsd: quote.price,
            priceSource: quote.source,
          },
          postings: [
            { code: L.player(accountId), currency: 'USD', amount: input.amountCents },
            { code: L.fxUsd, currency: 'USD', amount: -input.amountCents },
            { code: L.fxSol, currency: 'SOL', amount: total },
            { code: L.withdrawalsPending, currency: 'SOL', amount: -total },
          ],
        });
        await ChainOutbox.enqueue(t, {
          kind: 'withdrawal',
          idempotencyKey: `withdrawal:${correlationId}`,
          correlationId,
          from: this.d.hotAddress,
          to: input.toAddress,
          lamports: sent,
          reservedLamports: total,
        });
        const transfer = await t.query<{ id: bigint }>(
          'SELECT id FROM chain_transfers WHERE idempotency_key = $1',
          [`withdrawal:${correlationId}`],
        );
        const w = await t.query<{ id: bigint }>(
          `INSERT INTO withdrawals (account_id, client_key, amount_cents, price_micro_usd, price_publish_time, lamports_total,
                                    lamports_sent, to_address, transfer_id, journal_entry_id, correlation_id, ip)
           VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0), $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
          [
            accountId.toString(),
            input.clientKey,
            input.amountCents.toString(),
            quote.price.toString(),
            quote.publishTimeMs,
            total.toString(),
            sent.toString(),
            input.toAddress,
            (transfer.rows[0] as { id: bigint }).id.toString(),
            entry.entryId.toString(),
            correlationId,
            ip,
          ],
        );
        return (w.rows[0] as { id: bigint }).id;
      });
      this.d.log.info(
        {
          correlationId,
          accountId: accountId.toString(),
          cents: input.amountCents.toString(),
          lamportsSent: sent.toString(),
          priceMicroUsd: quote.price.toString(),
          to: input.toAddress,
        },
        'withdrawal requested (conversion)',
      );
      return {
        ok: true,
        id: id.toString(),
        amountCents: input.amountCents.toString(),
        lamportsSent: sent.toString(),
        toAddress: input.toAddress,
        duplicate: false,
      };
    } catch (err) {
      if (err instanceof WithdrawError_) {
        if (err.code === 'invalid_key') {
          const p = await this.existing(accountId, input.clientKey);
          if (p) return p;
        }
        return { ok: false, error: err.code };
      }
      throw err;
    }
  }

  /** The withdrawal already made with this client key, if any (idempotent retries). */
  async existing(accountId: bigint, clientKey: string): Promise<WithdrawResult | null> {
    const r = await this.d.db.query<{
      id: bigint;
      amount_cents: bigint;
      lamports_sent: bigint;
      to_address: string;
    }>(
      'SELECT id, amount_cents, lamports_sent, to_address FROM withdrawals WHERE account_id = $1 AND client_key = $2',
      [accountId.toString(), clientKey],
    );
    const w = r.rows[0];
    return w
      ? {
          ok: true,
          id: w.id.toString(),
          amountCents: w.amount_cents.toString(),
          lamportsSent: w.lamports_sent.toString(),
          toAddress: w.to_address,
          duplicate: true,
        }
      : null;
  }

  /** Outbox hook: a withdrawal that can never be sent is reversed in full. */
  async onTransferFailed(row: TransferRow): Promise<void> {
    if (row.kind !== 'withdrawal') return;
    await tx(this.d.db, async (t) => {
      const w = await t.query<{
        id: bigint;
        account_id: bigint;
        amount_cents: bigint;
        lamports_total: bigint;
        refund_entry_id: bigint | null;
      }>(
        'SELECT id, account_id, amount_cents, lamports_total, refund_entry_id FROM withdrawals WHERE transfer_id = $1 FOR UPDATE',
        [row.id.toString()],
      );
      const r = w.rows[0];
      if (!r || r.refund_entry_id !== null) return;
      const entry = await postEntry(t, {
        kind: 'withdrawal_refund',
        correlationId: row.correlation_id,
        idempotencyKey: `withdraw-refund:${r.id.toString()}`,
        memo: { withdrawal: r.id, transfer: row.id },
        postings: [
          { code: L.withdrawalsPending, currency: 'SOL', amount: r.lamports_total },
          { code: L.fxSol, currency: 'SOL', amount: -r.lamports_total },
          { code: L.fxUsd, currency: 'USD', amount: r.amount_cents },
          { code: L.player(r.account_id), currency: 'USD', amount: -r.amount_cents },
        ],
      });
      await t.query('UPDATE withdrawals SET refund_entry_id = $2 WHERE id = $1', [
        r.id.toString(),
        entry.entryId.toString(),
      ]);
    });
    this.d.log.warn(
      { correlationId: row.correlation_id, transfer: row.id.toString() },
      'withdrawal failed and was refunded in full',
    );
  }

  async history(accountId: bigint): Promise<
    {
      id: string;
      amountCents: string;
      sol: string;
      to: string;
      status: string;
      signature: string | null;
      at: string;
    }[]
  > {
    const r = await this.d.db.query<{
      id: bigint;
      amount_cents: bigint;
      lamports_sent: bigint;
      to_address: string;
      status: string;
      signature: string | null;
      refund_entry_id: bigint | null;
      created_at: Date;
    }>(
      `SELECT w.id, w.amount_cents, w.lamports_sent, w.to_address, t.status, t.signature, w.refund_entry_id, w.created_at
         FROM withdrawals w JOIN chain_transfers t ON t.id = w.transfer_id
        WHERE w.account_id = $1 ORDER BY w.created_at DESC LIMIT 50`,
      [accountId.toString()],
    );
    return r.rows.map((x) => ({
      id: x.id.toString(),
      amountCents: x.amount_cents.toString(),
      sol: lamports(x.lamports_sent).toString(),
      to: x.to_address,
      status:
        x.refund_entry_id !== null ? 'refunded' : x.status === 'settled' ? 'paid' : 'processing',
      signature: x.status === 'settled' ? x.signature : null,
      at: x.created_at.toISOString(),
    }));
  }

  /** Public payout feed: settled withdrawals with transaction hashes, no account details. */
  async payoutFeed(): Promise<{ sol: string; signature: string; at: string }[]> {
    const r = await this.d.db.query<{
      amount_lamports: bigint;
      signature: string;
      updated_at: Date;
    }>(
      `SELECT amount_lamports, signature, updated_at FROM chain_transfers
        WHERE kind = 'withdrawal' AND status = 'settled' ORDER BY updated_at DESC LIMIT 50`,
    );
    return r.rows.map((x) => ({
      sol: x.amount_lamports.toString(),
      signature: x.signature,
      at: x.updated_at.toISOString(),
    }));
  }
}
