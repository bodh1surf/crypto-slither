/**
 * Postgres access: a pool, a transaction helper, and a migration runner.
 * Plain SQL via `pg` (see DECISIONS.md). NUMERIC columns are parsed to bigint
 * so money never passes through a JS float.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

// NUMERIC (oid 1700) and INT8 (oid 20) -> bigint. Never float.
pg.types.setTypeParser(1700, (v) => BigInt(v));
pg.types.setTypeParser(20, (v) => BigInt(v));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = Db | Tx;

export function createDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // An idle connection dropped by the database (restart, network blip, admin kill) emits
  // 'error' on the pool. Unhandled, that crashes the whole game server. The pool already
  // discards the broken client and opens a new one on the next query, so log and carry on.
  pool.on('error', (err) => {
    console.error(
      JSON.stringify({
        level: 50,
        msg: 'database connection dropped',
        err: (err as Error).message,
      }),
    );
  });
  return pool;
}

/** Run `fn` in a transaction. SERIALIZABLE by default for money paths; retries serialization failures. */
export async function tx<T>(
  db: Db,
  fn: (t: Tx) => Promise<T>,
  isolation: 'SERIALIZABLE' | 'READ COMMITTED' = 'SERIALIZABLE',
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await db.connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const code = (err as { code?: string }).code;
      if ((code === '40001' || code === '40P01') && attempt < 5) continue; // serialization / deadlock
      throw err;
    } finally {
      client.release();
    }
  }
}

const here = dirname(fileURLToPath(import.meta.url));

export function migrationsDir(): string {
  // src/db -> ../../migrations ; dist -> ../migrations
  for (const p of [join(here, '../../migrations'), join(here, '../migrations')]) {
    try {
      readdirSync(p);
      return p;
    } catch {
      // try next
    }
  }
  throw new Error('migrations directory not found');
}

/** Apply pending migrations in filename order, each in its own transaction. */
export async function migrate(db: Db, dir = migrationsDir()): Promise<string[]> {
  await db.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
  );
  const done = new Set(
    (await db.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map(
      (r) => r.name,
    ),
  );
  const applied: string[] = [];
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.sql'))
    .sort()) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(dir, f), 'utf8');
    await tx(
      db,
      async (t) => {
        await t.query('SELECT pg_advisory_xact_lock(4242)');
        const again = await t.query('SELECT 1 FROM schema_migrations WHERE name = $1', [f]);
        if (again.rowCount) return;
        await t.query(sql);
        await t.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        applied.push(f);
      },
      'READ COMMITTED',
    );
  }
  return applied;
}
