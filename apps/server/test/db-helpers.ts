import { randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import pg from 'pg';
import { createDb, migrate, type Db } from '../src/db/db.js';
import { ensureSystemAccounts } from '../src/ledger/ledger.js';

/** A brand-new migrated database for one test file. */
export async function freshDb(): Promise<{ db: Db; url: string; drop: () => Promise<void> }> {
  const base = inject('testDatabaseUrl');
  const name = `arena_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  const db = createDb(url.toString());
  await migrate(db);
  await ensureSystemAccounts(db);
  return {
    db,
    url: url.toString(),
    drop: async () => {
      await db.end();
      const a = new pg.Client({ connectionString: base });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}
