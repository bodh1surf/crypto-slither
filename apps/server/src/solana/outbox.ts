/**
 * Outbox for every outgoing on-chain transfer.
 *
 * State machine per row:
 *   pending -> signed -> broadcast -> confirmed -> settled
 *                 \__________\_____-> expired -> pending (new attempt)
 *                                 \-> failed (on-chain error; alert, no ledger)
 *
 * Rules:
 *  - The signed bytes, signature and last valid block height are written to
 *    the database BEFORE broadcast. After a crash we rebroadcast the exact
 *    same bytes (same signature, so it can land at most once).
 *  - A new attempt with a new signature is made ONLY after the previous
 *    signature is proven unable to land: not found on chain AND the chain's
 *    block height is past its last valid block height. Never retry blind.
 *  - The ledger entry is posted only after finalized confirmation, with an
 *    idempotency key per transfer, so settlement happens exactly once.
 */
import type { Keypair } from '@solana/web3.js';
import type { AlertSink } from '../alerts.js';
import { tx, type Db, type Tx } from '../db/db.js';
import { postEntry, type PostingInput } from '../ledger/ledger.js';
import type { Logger } from '../logger.js';
import type { Chain } from './chain.js';

export type TransferKind = 'sweep_to_hot' | 'hot_to_cold' | 'withdrawal' | 'owner_draw';

export interface TransferRow {
  id: bigint;
  kind: TransferKind;
  idempotency_key: string;
  correlation_id: string;
  from_address: string;
  to_address: string;
  amount_lamports: bigint;
  status: string;
  signature: string | null;
  raw_tx: string | null;
  last_valid_block_height: bigint | null;
  attempts: number;
  /** Withdrawals: lamports reserved in withdrawals_pending (sent + fee estimate). */
  reserved_lamports: bigint | null;
}

export interface EnqueueInput {
  kind: TransferKind;
  idempotencyKey: string;
  correlationId: string;
  from: string;
  to: string;
  lamports: bigint;
  /** Withdrawals: what the request reserved in withdrawals_pending. */
  reservedLamports?: bigint;
}

export interface OutboxDeps {
  db: Db;
  chain: Chain;
  alerts: AlertSink;
  log: Logger;
  /** Resolve the signing key for a source address (deposit address or hot wallet). */
  signerFor: (address: string) => Promise<Keypair>;
  /**
   * Ledger postings for a finalized transfer, by kind. With `failed`, the transfer landed
   * with an on-chain error and only its fee left the source.
   */
  settlementPostings: (row: TransferRow, feeLamports: bigint, failed?: boolean) => PostingInput[];
  /** Called once when a transfer is marked failed (e.g. refund a withdrawal). */
  onFailed?: (row: TransferRow) => Promise<void>;
  maxAttempts?: number;
}

export class ChainOutbox {
  private current: Promise<void> | null = null;
  private rerun = false;
  constructor(private readonly d: OutboxDeps) {}

  /** Insert a transfer intent inside the caller's transaction. Idempotent on the key. */
  static async enqueue(t: Tx | Db, e: EnqueueInput): Promise<boolean> {
    if (e.lamports <= 0n) throw new RangeError('transfer amount must be positive');
    const r = await t.query(
      `INSERT INTO chain_transfers (kind, idempotency_key, correlation_id, from_address, to_address, amount_lamports,
                                    reserved_lamports, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending') ON CONFLICT (idempotency_key) DO NOTHING`,
      [
        e.kind,
        e.idempotencyKey,
        e.correlationId,
        e.from,
        e.to,
        e.lamports.toString(),
        e.reservedLamports?.toString() ?? null,
      ],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /** Advance every open transfer one step where possible. Serialised like DepositService.processPending. */
  process(): Promise<void> {
    if (this.current) {
      this.rerun = true;
      return this.current;
    }
    this.current = (async () => {
      try {
        do {
          this.rerun = false;
          await this.processOnce();
        } while (this.rerun);
      } finally {
        this.current = null;
      }
    })();
    return this.current;
  }

  private async processOnce(): Promise<void> {
    {
      const open = await this.d.db.query<TransferRow>(
        `SELECT id, kind, idempotency_key, correlation_id, from_address, to_address, amount_lamports, status,
                signature, raw_tx, last_valid_block_height, attempts, reserved_lamports
           FROM chain_transfers WHERE status IN ('pending', 'signed', 'broadcast', 'confirmed') ORDER BY id LIMIT 100`,
      );
      for (const row of open.rows) {
        try {
          await this.step(row);
        } catch (err) {
          this.d.log.warn(
            {
              correlationId: row.correlation_id,
              transfer: row.id.toString(),
              err: (err as Error).message,
            },
            'transfer step failed',
          );
          await this.d.db.query(
            'UPDATE chain_transfers SET last_error = $2, updated_at = now() WHERE id = $1',
            [row.id.toString(), (err as Error).message.slice(0, 500)],
          );
        }
      }
    }
  }

  private log(row: TransferRow) {
    return this.d.log.child({
      correlationId: row.correlation_id,
      transfer: row.id.toString(),
      kind: row.kind,
    });
  }

  private async step(row: TransferRow): Promise<void> {
    switch (row.status) {
      case 'pending':
        return this.signAndSend(row);
      case 'signed':
      case 'broadcast':
        return this.checkLanded(row);
      case 'confirmed':
        return this.settle(row);
    }
  }

  private async signAndSend(row: TransferRow): Promise<void> {
    if (row.attempts >= (this.d.maxAttempts ?? 5)) {
      await this.markFailed(row, 'max attempts reached');
      return;
    }
    if (row.kind === 'withdrawal' || row.kind === 'owner_draw' || row.kind === 'hot_to_cold') {
      // Do not sign what the hot wallet cannot pay: wait (and alert) for a top-up from cold.
      // The finalized balance does not yet show transfers still in flight from the same
      // wallet, and the wallet must keep its rent-exempt minimum (it is never emptied).
      const fee = this.d.chain.transferFee();
      const bal = await this.d.chain.getBalance(row.from_address);
      const inflight = await this.d.db.query<{ s: bigint; n: bigint }>(
        `SELECT COALESCE(sum(amount_lamports), 0)::NUMERIC(30,0) AS s, count(*)::INT8 AS n
           FROM chain_transfers
          WHERE from_address = $1 AND id <> $2 AND status IN ('signed', 'broadcast')`,
        [row.from_address, row.id.toString()],
      );
      const committed = (inflight.rows[0]?.s ?? 0n) + (inflight.rows[0]?.n ?? 0n) * fee;
      const need = row.amount_lamports + fee + (await this.d.chain.rentExemptMinimum());
      if (bal - committed < need) {
        this.d.alerts.raise('hot_insufficient', row.from_address, {
          needLamports: need,
          haveLamports: bal,
          inFlightLamports: committed,
          transfer: row.id,
        });
        return;
      }
    }
    const signer = await this.d.signerFor(row.from_address);
    const signed = await this.d.chain.signTransfer(signer, row.to_address, row.amount_lamports);
    // Persist BEFORE broadcast so a crash can always find out what happened.
    const upd = await this.d.db.query(
      `UPDATE chain_transfers SET status = 'signed', signature = $2, raw_tx = $3, last_valid_block_height = $4,
              attempts = attempts + 1, updated_at = now() WHERE id = $1 AND status = 'pending'`,
      [
        row.id.toString(),
        signed.signature,
        signed.rawBase64,
        signed.lastValidBlockHeight.toString(),
      ],
    );
    if (!upd.rowCount) return; // someone else advanced it
    this.log(row).info({ signature: signed.signature }, 'transfer signed');
    await this.d.chain.sendRaw(signed.rawBase64);
    await this.d.db.query(
      `UPDATE chain_transfers SET status = 'broadcast', updated_at = now() WHERE id = $1`,
      [row.id.toString()],
    );
    this.log(row).info({ signature: signed.signature }, 'transfer broadcast');
  }

  private async checkLanded(row: TransferRow): Promise<void> {
    if (!row.signature || !row.raw_tx || row.last_valid_block_height === null) {
      throw new Error('signed transfer is missing its signature record');
    }
    const st = await this.d.chain.getSignatureStatus(row.signature);
    if (st.kind === 'finalized') {
      if (st.ok) {
        await this.d.db.query(
          `UPDATE chain_transfers SET status = 'confirmed', updated_at = now() WHERE id = $1`,
          [row.id.toString()],
        );
        await this.settle({ ...row, status: 'confirmed' });
      } else {
        // Landed with an error: nothing was sent, but the source paid the fee. Book it.
        const look = await this.d.chain.getFinalizedTx(row.signature);
        if (look.kind !== 'failed') return; // not readable yet: try again next pass
        await this.markFailed(row, st.error ?? look.error, look.fee);
      }
      return;
    }
    if (st.kind === 'pending') return; // landed, not yet finalized
    // Not found. Only a block height past last-valid proves it can never land.
    const height = await this.d.chain.getBlockHeight();
    if (height > row.last_valid_block_height) {
      // Re-check once more after reading the height, to close the race with late landing.
      const again = await this.d.chain.getSignatureStatus(row.signature);
      if (again.kind !== 'not_found') return;
      await this.d.db.query(
        `UPDATE chain_transfers SET status = 'pending', prior_signatures = array_append(prior_signatures, signature),
                signature = NULL, raw_tx = NULL, last_valid_block_height = NULL, updated_at = now()
          WHERE id = $1 AND status IN ('signed', 'broadcast')`,
        [row.id.toString()],
      );
      this.log(row).warn(
        { expiredSignature: row.signature },
        'transfer expired without landing; will re-sign',
      );
      return;
    }
    // Still valid but not seen: rebroadcast the SAME bytes (cannot double-spend).
    await this.d.chain.sendRaw(row.raw_tx).catch((err: unknown) => {
      this.log(row).debug({ err: (err as Error).message }, 'rebroadcast rejected');
    });
  }

  private async settle(row: TransferRow): Promise<void> {
    if (!row.signature) throw new Error('confirmed transfer without signature');
    const look = await this.d.chain.getFinalizedTx(row.signature);
    if (look.kind !== 'finalized') return; // try again next pass
    const fee = look.tx.fee;
    await tx(this.d.db, async (t) => {
      const lock = await t.query(
        `SELECT 1 FROM chain_transfers WHERE id = $1 AND status = 'confirmed' FOR UPDATE`,
        [row.id.toString()],
      );
      if (!lock.rowCount) return;
      const entry = await postEntry(t, {
        kind: `chain_${row.kind}`,
        correlationId: row.correlation_id,
        idempotencyKey: `chain:${row.id.toString()}`,
        memo: {
          signature: row.signature,
          from: row.from_address,
          to: row.to_address,
          lamports: row.amount_lamports,
          fee,
        },
        postings: this.d.settlementPostings(row, fee),
      });
      await t.query(
        `UPDATE chain_transfers SET status = 'settled', fee_lamports = $2, journal_entry_id = $3, updated_at = now() WHERE id = $1`,
        [row.id.toString(), fee.toString(), entry.entryId.toString()],
      );
    });
    this.log(row).info({ signature: row.signature, fee: fee.toString() }, 'transfer settled');
  }

  /** `fee`: what an on-chain failure cost the source (0 when nothing ever landed). */
  private async markFailed(row: TransferRow, reason: string, fee = 0n): Promise<void> {
    const changed = await tx(this.d.db, async (t) => {
      const lock = await t.query(
        `SELECT 1 FROM chain_transfers WHERE id = $1
            AND status IN ('pending', 'signed', 'broadcast', 'confirmed') FOR UPDATE`,
        [row.id.toString()],
      );
      if (!lock.rowCount) return false;
      const legs = this.d.settlementPostings(row, fee, true);
      const entry =
        legs.length > 0
          ? await postEntry(t, {
              kind: `chain_${row.kind}_failed_fee`,
              correlationId: row.correlation_id,
              idempotencyKey: `chain-failed-fee:${row.id.toString()}`,
              memo: { signature: row.signature, from: row.from_address, fee },
              postings: legs,
            })
          : null;
      await t.query(
        `UPDATE chain_transfers SET status = 'failed', last_error = $2, fee_lamports = $3,
                journal_entry_id = $4, updated_at = now() WHERE id = $1`,
        [
          row.id.toString(),
          reason.slice(0, 500),
          fee > 0n ? fee.toString() : null,
          entry?.entryId.toString() ?? null,
        ],
      );
      return true;
    });
    if (!changed) return;
    this.d.alerts.raise('transfer_failed', row.id.toString(), {
      kind: row.kind,
      correlationId: row.correlation_id,
      signature: row.signature,
      reason,
    });
    await this.d.onFailed?.({ ...row, status: 'failed' });
  }
}
