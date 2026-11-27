/**
 * Cosmetics shop: buy a skin once with account balance, equip owned skins.
 * Money path: the purchase is one SERIALIZABLE transaction that checks the
 * balance, posts player -> revenue:cosmetics, and records ownership. The
 * ledger idempotency key (account, skin) makes a double purchase impossible.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_SKIN, SKINS, skinById } from '@arena/shared';
import { tx, type Db, type Queryable } from '../db/db.js';
import { L, playerBalanceCents, postEntry } from '../ledger/ledger.js';
import type { Logger } from '../logger.js';

export type BuyResult =
  | { ok: true; alreadyOwned: boolean }
  | { ok: false; error: 'unknown_skin' | 'insufficient_balance' };

export async function ownedSkins(q: Queryable, accountId: bigint): Promise<string[]> {
  const r = await q.query<{ skin_id: string }>(
    'SELECT skin_id FROM cosmetics_owned WHERE account_id = $1',
    [accountId.toString()],
  );
  const owned = new Set(r.rows.map((x) => x.skin_id));
  for (const s of SKINS) if (s.priceCents === 0n) owned.add(s.id); // free skins are always owned
  return [...owned];
}

export async function equippedSkin(q: Queryable, accountId: bigint): Promise<string> {
  const r = await q.query<{ equipped_skin: string }>(
    'SELECT equipped_skin FROM accounts WHERE id = $1',
    [accountId.toString()],
  );
  const id = r.rows[0]?.equipped_skin ?? DEFAULT_SKIN;
  return skinById(id) ? id : DEFAULT_SKIN;
}

export async function buySkin(
  db: Db,
  accountId: bigint,
  skinId: string,
  log: Logger,
): Promise<BuyResult> {
  const skin = skinById(skinId);
  if (!skin) return { ok: false, error: 'unknown_skin' };
  if (skin.priceCents === 0n) return { ok: true, alreadyOwned: true };
  const correlationId = randomUUID();
  const res = await tx(db, async (t): Promise<BuyResult> => {
    const owned = await t.query(
      'SELECT 1 FROM cosmetics_owned WHERE account_id = $1 AND skin_id = $2',
      [accountId.toString(), skin.id],
    );
    if (owned.rowCount) return { ok: true, alreadyOwned: true };
    if ((await playerBalanceCents(t, accountId)) < skin.priceCents)
      return { ok: false, error: 'insufficient_balance' };
    const entry = await postEntry(t, {
      kind: 'cosmetic_purchase',
      correlationId,
      idempotencyKey: `cosmetic:${accountId.toString()}:${skin.id}`,
      memo: { accountId, skin: skin.id, priceCents: skin.priceCents },
      postings: [
        { code: L.player(accountId), currency: 'USD', amount: skin.priceCents },
        { code: L.cosmetics, currency: 'USD', amount: -skin.priceCents },
      ],
    });
    await t.query(
      'INSERT INTO cosmetics_owned (account_id, skin_id, price_cents, journal_entry_id) VALUES ($1, $2, $3, $4)',
      [accountId.toString(), skin.id, skin.priceCents.toString(), entry.entryId.toString()],
    );
    return { ok: true, alreadyOwned: false };
  });
  if (res.ok && !res.alreadyOwned) {
    log.info(
      {
        correlationId,
        accountId: accountId.toString(),
        skin: skin.id,
        cents: skin.priceCents.toString(),
      },
      'cosmetic purchased',
    );
  }
  return res;
}

export async function equipSkin(db: Db, accountId: bigint, skinId: string): Promise<boolean> {
  if (!skinById(skinId)) return false;
  if (!(await ownedSkins(db, accountId)).includes(skinId)) return false;
  await db.query('UPDATE accounts SET equipped_skin = $2 WHERE id = $1', [
    accountId.toString(),
    skinId,
  ]);
  return true;
}
