import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { tx, type Db } from '../src/db/db.js';
import {
  L,
  LedgerError,
  balanceOf,
  ensurePlayerAccount,
  playerBalanceCents,
  postEntry,
  reservesSnapshot,
  trialBalance,
  validateEntry,
} from '../src/ledger/ledger.js';
import { freshDb } from './db-helpers.js';

let db: Db;
let drop: () => Promise<void>;
let accountSeq = 0n;

beforeAll(async () => {
  ({ db, drop } = await freshDb());
});
afterAll(async () => {
  await drop();
});

async function newAccount(): Promise<bigint> {
  accountSeq++;
  const r = await db.query<{ id: bigint }>(
    `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip)
     VALUES ($1, 'x', 'p' || substr(md5($1), 1, 10), '127.0.0.1', now(), '127.0.0.1') RETURNING id`,
    [`l${accountSeq}-${randomUUID()}@test.local`],
  );
  const id = r.rows[0]!.id;
  await ensurePlayerAccount(db, id);
  return id;
}

/** A deposit-shaped entry: SOL in at custody, USD owed to the player. */
function depositEntry(accountId: bigint, lamports: bigint, centsOwed: bigint, key?: string) {
  return {
    kind: 'deposit',
    correlationId: randomUUID(),
    ...(key ? { idempotencyKey: key } : {}),
    postings: [
      { code: L.custodyDeposits, currency: 'SOL' as const, amount: lamports },
      { code: L.fxSol, currency: 'SOL' as const, amount: -lamports },
      { code: L.fxUsd, currency: 'USD' as const, amount: centsOwed },
      { code: L.player(accountId), currency: 'USD' as const, amount: -centsOwed },
    ],
  };
}

describe('ledger', () => {
  it('derives balances from postings', async () => {
    const a = await newAccount();
    await tx(db, (t) => postEntry(t, depositEntry(a, 1_000_000_000n, 15_000n)));
    expect(await playerBalanceCents(db, a)).toBe(15_000n);
    expect(await balanceOf(db, L.custodyDeposits)).toBeGreaterThanOrEqual(1_000_000_000n);
  });

  it('rejects unbalanced entries in application code', () => {
    expect(() =>
      validateEntry({
        kind: 'x',
        correlationId: randomUUID(),
        postings: [
          { code: L.hot, currency: 'SOL', amount: 5n },
          { code: L.fxSol, currency: 'SOL', amount: -4n },
        ],
      }),
    ).toThrow(LedgerError);
    expect(() =>
      validateEntry({
        kind: 'x',
        correlationId: randomUUID(),
        postings: [
          { code: L.hot, currency: 'SOL', amount: 0n },
          { code: L.fxSol, currency: 'SOL', amount: 0n },
        ],
      }),
    ).toThrow(LedgerError);
  });

  it('rejects unbalanced entries in the database even if application checks are bypassed', async () => {
    await expect(
      tx(db, async (t) => {
        const e = await t.query<{ id: bigint }>(
          `INSERT INTO journal_entries (kind, correlation_id) VALUES ('raw', $1) RETURNING id`,
          [randomUUID()],
        );
        const hot = await t.query<{ id: bigint }>(
          `SELECT id FROM ledger_accounts WHERE code = $1`,
          [L.hot],
        );
        await t.query(
          `INSERT INTO postings (entry_id, ledger_account_id, currency, amount) VALUES ($1, $2, 'SOL', 100)`,
          [e.rows[0]!.id.toString(), hot.rows[0]!.id.toString()],
        );
      }),
    ).rejects.toThrow(/unbalanced/);
  });

  it('rejects a posting whose currency does not match its account', async () => {
    await expect(
      tx(db, async (t) => {
        const e = await t.query<{ id: bigint }>(
          `INSERT INTO journal_entries (kind, correlation_id) VALUES ('raw', $1) RETURNING id`,
          [randomUUID()],
        );
        const hot = await t.query<{ id: bigint }>(
          `SELECT id FROM ledger_accounts WHERE code = $1`,
          [L.hot],
        );
        await t.query(
          `INSERT INTO postings (entry_id, ledger_account_id, currency, amount) VALUES ($1, $2, 'USD', 100)`,
          [e.rows[0]!.id.toString(), hot.rows[0]!.id.toString()],
        );
      }),
    ).rejects.toThrow(/does not match/);
  });

  it('is append-only: UPDATE, DELETE and TRUNCATE are refused', async () => {
    await expect(db.query('UPDATE postings SET amount = amount * 2')).rejects.toThrow(
      /append-only/,
    );
    await expect(db.query('DELETE FROM postings')).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM journal_entries')).rejects.toThrow(/append-only/);
    await expect(db.query('TRUNCATE postings CASCADE')).rejects.toThrow(/append-only/);
  });

  it('is idempotent on the idempotency key', async () => {
    const a = await newAccount();
    const key = `deposit:sig-${randomUUID()}`;
    const first = await tx(db, (t) => postEntry(t, depositEntry(a, 10n, 500n, key)));
    const second = await tx(db, (t) => postEntry(t, depositEntry(a, 10n, 500n, key)));
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.entryId).toBe(first.entryId);
    expect(await playerBalanceCents(db, a)).toBe(500n);
  });

  it('concurrent posts with the same key credit once', async () => {
    const a = await newAccount();
    const key = `deposit:race-${randomUUID()}`;
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => tx(db, (t) => postEntry(t, depositEntry(a, 10n, 700n, key)))),
    );
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(await playerBalanceCents(db, a)).toBe(700n);
  });

  it('trial balance is zero per currency after random entries', async () => {
    const a = await newAccount();
    await fc.assert(
      fc.asyncProperty(
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        async (l, c) => {
          await tx(db, (t) => postEntry(t, depositEntry(a, l, c)));
        },
      ),
      { numRuns: 25 },
    );
    const tb = await trialBalance(db);
    expect(tb['SOL']).toBe(0n);
    expect(tb['USD']).toBe(0n);
  });

  it('reserves snapshot sums SOL assets and USD liabilities', async () => {
    const r = await reservesSnapshot(db);
    expect(r.cashLamports).toBeGreaterThan(0n);
    expect(r.liabilitiesCents).toBeGreaterThan(0n);
  });
});

describe('database pool', () => {
  it('survives an idle connection being dropped by the database', async () => {
    const { createDb } = await import('../src/db/db.js');
    const url = (db as unknown as { options: { connectionString: string } }).options
      .connectionString;
    const pool = createDb(url);
    const pid = (await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    // Kill the idle connection from another session, as a database restart would.
    await db.query('SELECT pg_terminate_backend($1)', [pid]);
    await new Promise((r) => setTimeout(r, 300));
    // The process is still alive and the pool reconnects for the next query.
    expect((await pool.query<{ one: number }>('SELECT 1 AS one')).rows[0]!.one).toBe(1);
    await pool.end();
  });
});
