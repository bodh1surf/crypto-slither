/**
 * Double-entry, append-only ledger.
 *
 * - Every movement is a journal entry whose postings sum to zero per currency
 *   (checked here AND by a deferred constraint trigger in Postgres).
 * - Balances are derived from postings; no mutable balance column exists.
 * - Sign: amount > 0 debit, amount < 0 credit. Player balances are
 *   credit-normal liabilities, so a player's spendable balance is -sum.
 * - Entries may carry an idempotency key; re-posting the same key is a no-op
 *   that returns the original entry.
 */
import type { Queryable, Tx } from '../db/db.js';

export type Currency = 'USD' | 'SOL';
export type LedgerKind = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';

/** Well-known ledger account codes. */
export const L = {
  custodyDeposits: 'asset:custody:deposits:SOL',
  hot: 'asset:hot:SOL',
  cold: 'asset:cold:SOL',
  fxSol: 'equity:fx:SOL',
  fxUsd: 'equity:fx:USD',
  networkFees: 'expense:network_fees:SOL',
  /** SOL received below the minimum deposit: held, not credited, owed back on request. */
  unclaimedDeposits: 'liability:unclaimed_deposits:SOL',
  rake: 'revenue:rake:USD',
  expiredGold: 'revenue:expired_gold:USD',
  cosmetics: 'revenue:cosmetics:USD',
  /** Revenue distributed to the owner (debit-normal: grows as payouts are made). */
  ownerDraws: 'equity:owner_draws:USD',
  /** SOL promised to the owner while a payout is in flight (counted against reserves). */
  ownerDrawPending: 'liability:owner_draw_pending:SOL',
  inPlay: 'liability:in_play:USD',
  /** SOL owed to players whose withdrawal is queued or in flight. */
  withdrawalsPending: 'liability:withdrawals_pending:SOL',
  player: (accountId: bigint): string => `liability:player:${accountId.toString()}:USD`,
} as const;

const SYSTEM_ACCOUNTS: [string, LedgerKind, Currency][] = [
  [L.custodyDeposits, 'asset', 'SOL'],
  [L.hot, 'asset', 'SOL'],
  [L.cold, 'asset', 'SOL'],
  [L.fxSol, 'equity', 'SOL'],
  [L.fxUsd, 'equity', 'USD'],
  [L.networkFees, 'expense', 'SOL'],
  [L.unclaimedDeposits, 'liability', 'SOL'],
  [L.rake, 'revenue', 'USD'],
  [L.expiredGold, 'revenue', 'USD'],
  [L.cosmetics, 'revenue', 'USD'],
  [L.ownerDraws, 'equity', 'USD'],
  [L.ownerDrawPending, 'liability', 'SOL'],
  [L.inPlay, 'liability', 'USD'],
  [L.withdrawalsPending, 'liability', 'SOL'],
];

export interface PostingInput {
  code: string;
  currency: Currency;
  /** > 0 debit, < 0 credit. Never zero. */
  amount: bigint;
}

export interface EntryInput {
  kind: string;
  correlationId: string;
  idempotencyKey?: string;
  memo?: Record<string, unknown>;
  postings: PostingInput[];
}

export class LedgerError extends Error {}

export async function ensureSystemAccounts(q: Queryable): Promise<void> {
  for (const [code, kind, currency] of SYSTEM_ACCOUNTS) {
    await q.query(
      'INSERT INTO ledger_accounts (code, kind, currency) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING',
      [code, kind, currency],
    );
  }
}

export async function ensurePlayerAccount(q: Queryable, accountId: bigint): Promise<string> {
  const code = L.player(accountId);
  await q.query(
    `INSERT INTO ledger_accounts (code, kind, currency, account_id) VALUES ($1, 'liability', 'USD', $2)
     ON CONFLICT (code) DO NOTHING`,
    [code, accountId.toString()],
  );
  return code;
}

/** Validate an entry in application code before it reaches the database. */
export function validateEntry(e: EntryInput): void {
  if (e.postings.length < 2) throw new LedgerError('entry needs at least two postings');
  const sums = new Map<Currency, bigint>();
  for (const p of e.postings) {
    if (typeof p.amount !== 'bigint') throw new LedgerError('amount must be bigint');
    if (p.amount === 0n) throw new LedgerError('zero posting');
    sums.set(p.currency, (sums.get(p.currency) ?? 0n) + p.amount);
  }
  for (const [c, s] of sums) if (s !== 0n) throw new LedgerError(`entry unbalanced in ${c}: ${s}`);
}

/**
 * Post an entry inside the caller's transaction. Returns the entry id and
 * whether it already existed (idempotent replay).
 */
export async function postEntry(
  t: Tx,
  e: EntryInput,
): Promise<{ entryId: bigint; duplicate: boolean }> {
  validateEntry(e);
  if (e.idempotencyKey) {
    const existing = await t.query<{ id: bigint }>(
      'SELECT id FROM journal_entries WHERE idempotency_key = $1',
      [e.idempotencyKey],
    );
    if (existing.rows[0]) return { entryId: existing.rows[0].id, duplicate: true };
  }
  const memo = JSON.stringify(e.memo ?? {}, (_k, v: unknown) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
  const ins = await t.query<{ id: bigint }>(
    `INSERT INTO journal_entries (kind, correlation_id, idempotency_key, memo) VALUES ($1, $2, $3, $4::jsonb)
     RETURNING id`,
    [e.kind, e.correlationId, e.idempotencyKey ?? null, memo],
  );
  const entryId = (ins.rows[0] as { id: bigint }).id;
  for (const p of e.postings) {
    const acc = await t.query<{ id: bigint; currency: Currency }>(
      'SELECT id, currency FROM ledger_accounts WHERE code = $1',
      [p.code],
    );
    const row = acc.rows[0];
    if (!row) throw new LedgerError(`unknown ledger account ${p.code}`);
    if (row.currency !== p.currency) throw new LedgerError(`currency mismatch on ${p.code}`);
    await t.query(
      'INSERT INTO postings (entry_id, ledger_account_id, currency, amount) VALUES ($1, $2, $3, $4)',
      [entryId.toString(), row.id.toString(), p.currency, p.amount.toString()],
    );
  }
  return { entryId, duplicate: false };
}

/** Debit-normal balance of one ledger account (liabilities come back negative). */
export async function balanceOf(q: Queryable, code: string): Promise<bigint> {
  const r = await q.query<{ balance: bigint }>(
    'SELECT balance FROM ledger_balances WHERE code = $1',
    [code],
  );
  return r.rows[0]?.balance ?? 0n;
}

/** A player's spendable USD balance in cents. */
export async function playerBalanceCents(q: Queryable, accountId: bigint): Promise<bigint> {
  return -(await balanceOf(q, L.player(accountId)));
}

export interface ReservesSnapshot {
  /** SOL held across deposit addresses, hot and cold wallets. */
  cashLamports: bigint;
  /** Total owed to players (balances plus value currently in play), in cents. */
  liabilitiesCents: bigint;
  /** SOL owed: queued or in-flight withdrawals and owner payouts, and unclaimed deposits. */
  liabilitiesLamports: bigint;
}

export async function reservesSnapshot(q: Queryable): Promise<ReservesSnapshot> {
  const r = await q.query<{ cash: bigint | null; liab: bigint | null; liab_sol: bigint | null }>(
    `SELECT
       (SELECT COALESCE(sum(balance), 0) FROM ledger_balances WHERE kind = 'asset' AND currency = 'SOL')::NUMERIC(30,0) AS cash,
       (SELECT COALESCE(-sum(balance), 0) FROM ledger_balances WHERE kind = 'liability' AND currency = 'USD')::NUMERIC(30,0) AS liab,
       (SELECT COALESCE(-sum(balance), 0) FROM ledger_balances WHERE kind = 'liability' AND currency = 'SOL')::NUMERIC(30,0) AS liab_sol`,
  );
  const row = r.rows[0];
  return {
    cashLamports: row?.cash ?? 0n,
    liabilitiesCents: row?.liab ?? 0n,
    liabilitiesLamports: row?.liab_sol ?? 0n,
  };
}

/** Sum of all postings per currency; must always be zero. For audits and tests. */
export async function trialBalance(q: Queryable): Promise<Record<string, bigint>> {
  const r = await q.query<{ currency: string; s: bigint }>(
    'SELECT currency, COALESCE(sum(amount), 0)::NUMERIC(30,0) AS s FROM postings GROUP BY currency',
  );
  return Object.fromEntries(r.rows.map((x) => [x.currency, x.s]));
}
