/**
 * Deposits.
 *
 * Detection is by provider webhook (Helius), never by scanning the chain. The
 * webhook payload is untrusted: it only tells us WHICH signatures to look at.
 * Each signature is stored durably, then looked up ourselves at `finalized`
 * commitment, and credited only from the balance changes we observe.
 *
 * Idempotent on (signature, address): a unique index plus a ledger
 * idempotency key, so a replayed webhook can never credit twice.
 */
import { randomUUID } from 'node:crypto';
import { lamports, lamportsToCentsFloor, type Lamports } from '@arena/shared';
import type { AlertSink } from '../alerts.js';
import { tx, type Db } from '../db/db.js';
import { L, ensurePlayerAccount, postEntry } from '../ledger/ledger.js';
import type { Logger } from '../logger.js';
import type { PriceFeed } from '../price/price.js';
import type { Chain } from './chain.js';
import type { KeyStore } from './keystore.js';

export interface AddressRegistrar {
  /** Make the webhook provider watch this address. */
  add(address: string): Promise<void>;
}

export const noRegistrar: AddressRegistrar = { add: async () => {} };

/** Adds addresses to an existing Helius webhook (GET then PUT the full list), serialised. */
export class HeliusRegistrar implements AddressRegistrar {
  private chain: Promise<void> = Promise.resolve();
  constructor(
    private readonly apiKey: string,
    private readonly webhookId: string,
  ) {}

  add(address: string): Promise<void> {
    const run = async (): Promise<void> => {
      const base = `https://api.helius.xyz/v0/webhooks/${encodeURIComponent(this.webhookId)}?api-key=${encodeURIComponent(this.apiKey)}`;
      const cur = await fetch(base, { signal: AbortSignal.timeout(10_000) });
      if (!cur.ok) throw new Error(`helius GET ${cur.status}`);
      const hook = (await cur.json()) as Record<string, unknown> & { accountAddresses?: string[] };
      const list = new Set(hook.accountAddresses ?? []);
      if (list.has(address)) return;
      list.add(address);
      const body = {
        webhookURL: hook['webhookURL'],
        transactionTypes: hook['transactionTypes'],
        accountAddresses: [...list],
        webhookType: hook['webhookType'],
        authHeader: hook['authHeader'],
      };
      const put = await fetch(base, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (!put.ok) throw new Error(`helius PUT ${put.status}`);
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }
}

/** Pull signatures out of a Helius webhook body (enhanced or raw format). */
export function extractSignatures(body: unknown): string[] {
  const out = new Set<string>();
  const items = Array.isArray(body) ? body : [body];
  for (const it of items.slice(0, 200)) {
    if (typeof it !== 'object' || it === null) continue;
    const o = it as Record<string, unknown>;
    if (typeof o['signature'] === 'string') out.add(o['signature']);
    const t = o['transaction'] as { signatures?: unknown } | undefined;
    if (t && Array.isArray(t.signatures) && typeof t.signatures[0] === 'string')
      out.add(t.signatures[0]);
  }
  return [...out].filter((s) => /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s));
}

export interface DepositAddressInfo {
  address: string;
  minDepositLamports: Lamports;
}

export interface DepositServiceDeps {
  db: Db;
  chain: Chain;
  keystore: KeyStore;
  price: PriceFeed;
  registrar: AddressRegistrar;
  alerts: AlertSink;
  log: Logger;
  minDepositLamports: bigint;
  /** Give up on a signature that never finalises after this long. */
  pendingTimeoutMs?: number;
}

export type ProcessOutcome =
  'credited' | 'duplicate' | 'pending_price' | 'below_minimum' | 'not_ours';

export class DepositService {
  private current: Promise<void> | null = null;
  private rerun = false;
  constructor(private readonly d: DepositServiceDeps) {}

  async getOrCreateAddress(accountId: bigint): Promise<DepositAddressInfo> {
    const minDepositLamports = lamports(this.d.minDepositLamports);
    const existing = await this.d.db.query<{ address: string }>(
      'SELECT address FROM deposit_addresses WHERE account_id = $1',
      [accountId.toString()],
    );
    if (existing.rows[0]) return { address: existing.rows[0].address, minDepositLamports };
    const created = await tx(
      this.d.db,
      async (t) => {
        const again = await t.query<{ address: string }>(
          'SELECT address FROM deposit_addresses WHERE account_id = $1 FOR UPDATE',
          [accountId.toString()],
        );
        if (again.rows[0]) return { address: again.rows[0].address, isNew: false };
        const seq = await t.query<{ n: bigint }>("SELECT nextval('deposit_derivation_seq') AS n");
        const idx = Number(seq.rows[0]?.n ?? 0n);
        const address = this.d.keystore.depositKeypair(idx).publicKey.toBase58();
        await t.query(
          'INSERT INTO deposit_addresses (account_id, address, derivation_index) VALUES ($1, $2, $3)',
          [accountId.toString(), address, idx],
        );
        await ensurePlayerAccount(t, accountId);
        return { address, isNew: true };
      },
      'READ COMMITTED',
    );
    if (created.isNew) {
      try {
        await this.d.registrar.add(created.address);
      } catch (err) {
        this.d.alerts.raise('helius_registration_failed', created.address, {
          err: (err as Error).message,
        });
      }
    }
    return { address: created.address, minDepositLamports };
  }

  /** Webhook entry point: durably queue signatures, then process. */
  async enqueueSignatures(signatures: string[]): Promise<void> {
    for (const s of signatures) {
      await this.d.db.query(
        'INSERT INTO pending_signatures (signature) VALUES ($1) ON CONFLICT DO NOTHING',
        [s],
      );
    }
    void this.processPending();
  }

  /**
   * Process queued signatures and price-pending deposits. Calls are
   * serialised: a call made while a pass is running waits for a follow-up
   * pass, so work queued before the call is always covered when it resolves.
   */
  processPending(): Promise<void> {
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
      const sigs = await this.d.db.query<{ signature: string; first_seen: Date; attempts: number }>(
        'SELECT signature, first_seen, attempts FROM pending_signatures ORDER BY first_seen LIMIT 200',
      );
      for (const row of sigs.rows) {
        try {
          const done = await this.processSignature(row.signature);
          if (done) {
            await this.d.db.query('DELETE FROM pending_signatures WHERE signature = $1', [
              row.signature,
            ]);
          } else {
            await this.d.db.query(
              'UPDATE pending_signatures SET attempts = attempts + 1 WHERE signature = $1',
              [row.signature],
            );
            const age = Date.now() - row.first_seen.getTime();
            if (age > (this.d.pendingTimeoutMs ?? 3_600_000)) {
              this.d.alerts.raise('deposit_stuck', row.signature, {
                ageMs: age,
                attempts: row.attempts,
              });
            }
          }
        } catch (err) {
          await this.d.db.query(
            'UPDATE pending_signatures SET attempts = attempts + 1, last_error = $2 WHERE signature = $1',
            [row.signature, (err as Error).message.slice(0, 500)],
          );
        }
      }
      await this.creditPriceQueued();
    }
  }

  /** Returns true when the signature is fully handled (credited, ignored, or failed on-chain). */
  async processSignature(signature: string): Promise<boolean> {
    const look = await this.d.chain.getFinalizedTx(signature);
    if (look.kind === 'not_found') return false; // not finalized yet (or unknown): keep waiting
    if (look.kind === 'failed') return true; // a failed tx moves no funds
    const addrs = [...look.tx.deltas.entries()].filter(([, d]) => d > 0n);
    if (addrs.length === 0) return true;
    const known = await this.d.db.query<{ address: string; account_id: bigint }>(
      'SELECT address, account_id FROM deposit_addresses WHERE address = ANY($1)',
      [addrs.map(([a]) => a)],
    );
    for (const k of known.rows) {
      const amount = look.tx.deltas.get(k.address) ?? 0n;
      await this.recordDeposit(signature, k.address, k.account_id, amount, look.tx.slot);
    }
    return true;
  }

  /** Record one (signature, address) deposit exactly once, crediting it if possible. */
  async recordDeposit(
    signature: string,
    address: string,
    accountId: bigint,
    amount: bigint,
    slot: bigint,
  ): Promise<ProcessOutcome> {
    const correlationId = randomUUID();
    const log = this.d.log.child({
      correlationId,
      signature,
      address,
      accountId: accountId.toString(),
    });
    const below = amount < this.d.minDepositLamports;
    const outcome = await tx(this.d.db, async (t) => {
      const ins = await t.query<{ id: bigint }>(
        `INSERT INTO deposits (signature, address, account_id, amount_lamports, slot, status, correlation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (signature, address) DO NOTHING RETURNING id`,
        [
          signature,
          address,
          accountId.toString(),
          amount.toString(),
          slot.toString(),
          below ? 'below_minimum' : 'pending_price',
          correlationId,
        ],
      );
      const id = ins.rows[0]?.id;
      if (id === undefined) return 'duplicate' as const;
      if (below) {
        // Funds are ours to hold but are not owed as balance; booked so reserves stay true.
        await postEntry(t, {
          kind: 'deposit_below_minimum',
          correlationId,
          idempotencyKey: `deposit-below-min:${signature}:${address}`,
          memo: { signature, address, accountId, lamports: amount },
          postings: [
            { code: L.custodyDeposits, currency: 'SOL', amount },
            { code: L.unclaimedDeposits, currency: 'SOL', amount: -amount },
          ],
        });
        return 'below_minimum' as const;
      }
      const credited = await this.creditInTx(
        t,
        id,
        signature,
        address,
        accountId,
        amount,
        correlationId,
      );
      return credited ? ('credited' as const) : ('pending_price' as const);
    });
    if (outcome === 'below_minimum') {
      this.d.alerts.raise('below_minimum_deposit', `${signature}:${address}`, {
        lamports: amount,
        accountId,
      });
    }
    log.info({ outcome, lamports: amount.toString() }, 'deposit recorded');
    return outcome;
  }

  /** Convert at a fresh price and post the ledger entry. Returns false if the price is stale. */
  private async creditInTx(
    t: Parameters<Parameters<typeof tx>[1]>[0],
    depositId: bigint,
    signature: string,
    address: string,
    accountId: bigint,
    amount: bigint,
    correlationId: string,
  ): Promise<boolean> {
    const q = this.d.price.fresh();
    if (!q) return false; // never convert at a stale rate: queue instead
    const usd = lamportsToCentsFloor(lamports(amount), q.price);
    if (usd <= 0n) return false;
    const entry = await postEntry(t, {
      kind: 'deposit',
      correlationId,
      idempotencyKey: `deposit:${signature}:${address}`,
      memo: {
        signature,
        address,
        accountId,
        lamports: amount,
        priceMicroUsd: q.price,
        priceSource: q.source,
      },
      postings: [
        { code: L.custodyDeposits, currency: 'SOL', amount },
        { code: L.fxSol, currency: 'SOL', amount: -amount },
        { code: L.fxUsd, currency: 'USD', amount: usd },
        { code: L.player(accountId), currency: 'USD', amount: -usd },
      ],
    });
    await t.query(
      `UPDATE deposits SET status = 'credited', price_micro_usd = $2, price_publish_time = to_timestamp($3 / 1000.0),
              usd_cents = $4, journal_entry_id = $5, credited_at = now() WHERE id = $1`,
      [
        depositId.toString(),
        q.price.toString(),
        q.publishTimeMs,
        usd.toString(),
        entry.entryId.toString(),
      ],
    );
    this.d.log.info(
      {
        correlationId,
        signature,
        lamports: amount.toString(),
        cents: usd.toString(),
        priceMicroUsd: q.price.toString(),
        priceSource: q.source,
        pricePublishTimeMs: q.publishTimeMs,
      },
      'deposit credited (conversion)',
    );
    return true;
  }

  private async creditPriceQueued(): Promise<void> {
    if (!this.d.price.fresh()) return;
    const rows = await this.d.db.query<{
      id: bigint;
      signature: string;
      address: string;
      account_id: bigint;
      amount_lamports: bigint;
      correlation_id: string;
    }>(
      `SELECT id, signature, address, account_id, amount_lamports, correlation_id FROM deposits
        WHERE status = 'pending_price' ORDER BY id LIMIT 200`,
    );
    for (const r of rows.rows) {
      await tx(this.d.db, async (t) => {
        const lock = await t.query(
          `SELECT 1 FROM deposits WHERE id = $1 AND status = 'pending_price' FOR UPDATE`,
          [r.id.toString()],
        );
        if (!lock.rowCount) return;
        await this.creditInTx(
          t,
          r.id,
          r.signature,
          r.address,
          r.account_id,
          r.amount_lamports,
          r.correlation_id,
        );
      });
    }
  }
}
