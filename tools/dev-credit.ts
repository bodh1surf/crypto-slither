/**
 * DEVELOPMENT ONLY: credit play-test dollars to a local account without a
 * devnet deposit (the devnet faucet needs a human). Refuses to run unless the
 * database is on localhost, NODE_ENV=development and the cluster is devnet.
 * Booked as an owner capital entry so the ledger stays balanced.
 *
 *   pnpm dev:credit <email> <dollars>
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDb, tx } from '../apps/server/src/db/db.js';
import {
  L,
  ensurePlayerAccount,
  playerBalanceCents,
  postEntry,
} from '../apps/server/src/ledger/ledger.js';

const env = Object.fromEntries(
  readFileSync('apps/server/.env', 'utf8')
    .split('\n')
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const url = env['DATABASE_URL'] ?? '';
if (
  env['NODE_ENV'] !== 'development' ||
  env['SOLANA_CLUSTER'] !== 'devnet' ||
  !/@(127\.0\.0\.1|localhost)[:/]/.test(url)
) {
  console.error('Refusing: dev:credit only runs against a local development database on devnet.');
  process.exit(1);
}
const [email, dollars] = process.argv.slice(2);
const centsAmt = BigInt(Math.round(Number(dollars) * 100));
if (!email || centsAmt <= 0n) {
  console.error('usage: pnpm dev:credit <email> <dollars>');
  process.exit(1);
}
const db = createDb(url);
const r = await db.query<{ id: bigint }>('SELECT id FROM accounts WHERE lower(email) = lower($1)', [
  email,
]);
const id = r.rows[0]?.id;
if (id === undefined) {
  console.error('no such account');
  process.exit(1);
}
await ensurePlayerAccount(db, id);
await tx(db, (t) =>
  postEntry(t, {
    kind: 'dev_credit',
    correlationId: randomUUID(),
    memo: { note: 'development play-test credit', email },
    postings: [
      { code: L.fxUsd, currency: 'USD', amount: centsAmt },
      { code: L.player(id), currency: 'USD', amount: -centsAmt },
    ],
  }),
);
console.log(
  `credited ${dollars} to ${email}; balance now ${(await playerBalanceCents(db, id)).toString()} cents`,
);
await db.end();
