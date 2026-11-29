/**
 * Public profiles and friends. Display names are unique (migration 008), so a
 * name identifies one player. Nothing here touches money.
 */
import { levelOf } from '@arena/shared';
import { tx, type Db, type Queryable } from '../db/db.js';

export const MAX_FRIENDS = 200;
export const MAX_PENDING_OUT = 50;

export interface PublicProfile {
  name: string;
  level: number;
  xp: number;
  gamesPlayed: number;
  kills: number;
  cashouts: number;
  /** Net all-time: cash-outs and refunds received minus stakes paid. */
  winningsCents: string;
  memberSince: string;
}

export async function findByName(
  q: Queryable,
  name: string,
): Promise<{ id: bigint; name: string } | null> {
  const r = await q.query<{ id: bigint; display_name: string }>(
    `SELECT id, display_name FROM accounts WHERE lower(display_name) = lower($1) AND status = 'active'`,
    [name.trim()],
  );
  const row = r.rows[0];
  return row ? { id: row.id, name: row.display_name } : null;
}

/** A player's public profile, or null if unknown or they hide from the leaderboard. */
export async function publicProfile(q: Queryable, name: string): Promise<PublicProfile | null> {
  const r = await q.query<{
    id: bigint;
    display_name: string;
    xp: bigint;
    games_played: bigint;
    kills: bigint;
    cashouts: bigint;
    created_at: Date;
    show_on_leaderboard: boolean;
  }>(
    `SELECT id, display_name, xp, games_played, kills, cashouts, created_at, show_on_leaderboard
       FROM accounts WHERE lower(display_name) = lower($1) AND status = 'active'`,
    [name.trim()],
  );
  const a = r.rows[0];
  if (!a || !a.show_on_leaderboard) return null;
  const w = await q.query<{ winnings: bigint }>(
    `SELECT COALESCE(SUM(CASE kind
              WHEN 'stake' THEN -(memo->>'stake')::NUMERIC
              WHEN 'cashout' THEN (memo->>'net')::NUMERIC
              WHEN 'fault_refund' THEN (memo->>'amount')::NUMERIC
              ELSE 0 END), 0)::NUMERIC(30,0) AS winnings
       FROM journal_entries
      WHERE kind IN ('stake', 'cashout', 'fault_refund') AND memo->>'accountId' = $1`,
    [a.id.toString()],
  );
  const xp = Number(a.xp);
  return {
    name: a.display_name,
    level: levelOf(xp).level,
    xp,
    gamesPlayed: Number(a.games_played),
    kills: Number(a.kills),
    cashouts: Number(a.cashouts),
    winningsCents: (w.rows[0]?.winnings ?? 0n).toString(),
    memberSince: a.created_at.toISOString(),
  };
}

export type FriendResult =
  | 'requested'
  | 'accepted'
  | 'already_friends'
  | 'already_requested'
  | 'not_found'
  | 'self'
  | 'blocked'
  | 'too_many';

/** Ask `name` to be friends. If they already asked us, this accepts instead. */
export async function requestFriend(db: Db, me: bigint, name: string): Promise<FriendResult> {
  const them = await findByName(db, name);
  if (!them) return 'not_found';
  if (them.id === me) return 'self';
  // A block (either way) refuses requests, so it can't be undone by asking again.
  const blocked = await db.query(
    `SELECT 1 FROM player_blocks
      WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)`,
    [me.toString(), them.id.toString()],
  );
  if (blocked.rowCount) return 'blocked';
  return tx(db, async (t) => {
    const existing = await t.query<{ requester_id: bigint; status: string }>(
      `SELECT requester_id, status FROM friendships
        WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)
        FOR UPDATE`,
      [me.toString(), them.id.toString()],
    );
    const row = existing.rows[0];
    if (row?.status === 'accepted') return 'already_friends';
    if (row && row.requester_id === me) return 'already_requested';
    if (row) {
      await t.query(
        `UPDATE friendships SET status = 'accepted', accepted_at = now()
          WHERE requester_id = $1 AND addressee_id = $2`,
        [them.id.toString(), me.toString()],
      );
      return 'accepted';
    }
    const counts = await t.query<{ friends: bigint; pending: bigint }>(
      `SELECT count(*) FILTER (WHERE status = 'accepted')::INT8 AS friends,
              count(*) FILTER (WHERE status = 'pending' AND requester_id = $1)::INT8 AS pending
         FROM friendships WHERE requester_id = $1 OR addressee_id = $1`,
      [me.toString()],
    );
    const c = counts.rows[0];
    if (Number(c?.friends ?? 0n) >= MAX_FRIENDS || Number(c?.pending ?? 0n) >= MAX_PENDING_OUT) {
      return 'too_many';
    }
    await t.query(
      `INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'pending')`,
      [me.toString(), them.id.toString()],
    );
    return 'requested';
  });
}

/** Accept a pending request from `name`. */
export async function acceptFriend(db: Db, me: bigint, name: string): Promise<boolean> {
  const them = await findByName(db, name);
  if (!them) return false;
  const r = await db.query(
    `UPDATE friendships SET status = 'accepted', accepted_at = now()
      WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'`,
    [them.id.toString(), me.toString()],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Decline, cancel or unfriend: removes whatever is between us and `name`. */
export async function removeFriend(db: Db, me: bigint, name: string): Promise<boolean> {
  const them = await findByName(db, name);
  if (!them) return false;
  const r = await db.query(
    `DELETE FROM friendships
      WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
    [me.toString(), them.id.toString()],
  );
  return (r.rowCount ?? 0) > 0;
}

export interface FriendList {
  friends: { name: string; accountId: bigint }[];
  incoming: string[];
  outgoing: string[];
}

export async function listFriends(q: Queryable, me: bigint): Promise<FriendList> {
  const r = await q.query<{
    other_id: bigint;
    other_name: string;
    status: string;
    mine: boolean;
  }>(
    `SELECT a.id AS other_id, a.display_name AS other_name, f.status, f.requester_id = $1 AS mine
       FROM friendships f
       JOIN accounts a ON a.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
      WHERE (f.requester_id = $1 OR f.addressee_id = $1) AND a.status = 'active'
      ORDER BY lower(a.display_name)`,
    [me.toString()],
  );
  const out: FriendList = { friends: [], incoming: [], outgoing: [] };
  for (const x of r.rows) {
    if (x.status === 'accepted') out.friends.push({ name: x.other_name, accountId: x.other_id });
    else if (x.mine) out.outgoing.push(x.other_name);
    else out.incoming.push(x.other_name);
  }
  return out;
}
