/**
 * Direct messages between friends, blocking, and reports. Only accepted friends can
 * message each other; a block stops messages both ways and ends the friendship.
 * Nothing here touches money. Messages are plain text, at most 500 characters.
 */
import { tx, type Db, type Queryable } from '../db/db.js';
import { findByName } from './friends.js';

export const MAX_BODY = 500;

/** Printable text only, trimmed, length-capped. Returns null when nothing is left. */
export function cleanBody(raw: string): string | null {
  const s = Array.from(raw.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\n' ? '\n' : '')))
    .slice(0, MAX_BODY)
    .join('')
    .trim();
  return s.length > 0 ? s : null;
}

async function areFriends(q: Queryable, a: bigint, b: bigint): Promise<boolean> {
  const r = await q.query(
    `SELECT 1 FROM friendships WHERE status = 'accepted'
        AND ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))`,
    [a.toString(), b.toString()],
  );
  return (r.rowCount ?? 0) > 0;
}

async function blockedEitherWay(q: Queryable, a: bigint, b: bigint): Promise<boolean> {
  const r = await q.query(
    `SELECT 1 FROM player_blocks
      WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)`,
    [a.toString(), b.toString()],
  );
  return (r.rowCount ?? 0) > 0;
}

export type SendResult =
  | { ok: true; id: string; recipientId: bigint }
  | { ok: false; error: 'not_found' | 'not_friends' | 'blocked' | 'empty' };

export async function sendMessage(
  db: Db,
  me: bigint,
  toName: string,
  raw: string,
): Promise<SendResult> {
  const body = cleanBody(raw);
  if (body === null) return { ok: false, error: 'empty' };
  const them = await findByName(db, toName);
  if (!them || them.id === me) return { ok: false, error: 'not_found' };
  if (await blockedEitherWay(db, me, them.id)) return { ok: false, error: 'blocked' };
  if (!(await areFriends(db, me, them.id))) return { ok: false, error: 'not_friends' };
  const r = await db.query<{ id: bigint }>(
    `INSERT INTO direct_messages (sender_id, recipient_id, body) VALUES ($1, $2, $3) RETURNING id`,
    [me.toString(), them.id.toString(), body],
  );
  return { ok: true, id: (r.rows[0] as { id: bigint }).id.toString(), recipientId: them.id };
}

export interface Message {
  id: string;
  fromMe: boolean;
  body: string;
  at: string;
}

/** The newest messages with `name` (up to 50, oldest first), optionally before an id. */
export async function thread(
  q: Queryable,
  me: bigint,
  name: string,
  before?: bigint,
): Promise<{ name: string; messages: Message[] } | null> {
  const them = await findByName(q, name);
  if (!them) return null;
  const r = await q.query<{ id: bigint; sender_id: bigint; body: string; created_at: Date }>(
    `SELECT id, sender_id, body, created_at FROM direct_messages
      WHERE ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))
        AND ($3::BIGINT IS NULL OR id < $3)
      ORDER BY id DESC LIMIT 50`,
    [me.toString(), them.id.toString(), before?.toString() ?? null],
  );
  return {
    name: them.name,
    messages: r.rows.reverse().map((m) => ({
      id: m.id.toString(),
      fromMe: m.sender_id === me,
      body: m.body,
      at: m.created_at.toISOString(),
    })),
  };
}

export async function markRead(q: Queryable, me: bigint, name: string): Promise<void> {
  const them = await findByName(q, name);
  if (!them) return;
  await q.query(
    `UPDATE direct_messages SET read_at = now()
      WHERE recipient_id = $1 AND sender_id = $2 AND read_at IS NULL`,
    [me.toString(), them.id.toString()],
  );
}

export interface Conversation {
  name: string;
  last: string;
  lastAt: string;
  fromMe: boolean;
  unread: number;
}

/** One row per person you have messages with, newest first. */
export async function conversations(q: Queryable, me: bigint): Promise<Conversation[]> {
  const r = await q.query<{
    other: string;
    body: string;
    created_at: Date;
    from_me: boolean;
    unread: bigint;
  }>(
    `WITH mine AS (
       SELECT m.*, CASE WHEN m.sender_id = $1 THEN m.recipient_id ELSE m.sender_id END AS other_id
         FROM direct_messages m WHERE m.sender_id = $1 OR m.recipient_id = $1),
     last AS (SELECT DISTINCT ON (other_id) other_id, body, created_at, sender_id = $1 AS from_me
                FROM mine ORDER BY other_id, id DESC)
     SELECT a.display_name AS other, l.body, l.created_at, l.from_me,
            (SELECT count(*) FROM mine u WHERE u.other_id = l.other_id
                AND u.recipient_id = $1 AND u.read_at IS NULL)::INT8 AS unread
       FROM last l JOIN accounts a ON a.id = l.other_id
      ORDER BY l.created_at DESC LIMIT 50`,
    [me.toString()],
  );
  return r.rows.map((x) => ({
    name: x.other,
    last: x.body.slice(0, 80),
    lastAt: x.created_at.toISOString(),
    fromMe: x.from_me,
    unread: Number(x.unread),
  }));
}

export async function unreadCount(q: Queryable, me: bigint): Promise<number> {
  const r = await q.query<{ n: bigint }>(
    `SELECT count(*)::INT8 AS n FROM direct_messages WHERE recipient_id = $1 AND read_at IS NULL`,
    [me.toString()],
  );
  return Number(r.rows[0]?.n ?? 0n);
}

/** Block: stops messages both ways and ends any friendship or pending request. */
export async function block(db: Db, me: bigint, name: string): Promise<boolean> {
  const them = await findByName(db, name);
  if (!them || them.id === me) return false;
  await tx(db, async (t) => {
    await t.query(
      `INSERT INTO player_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [me.toString(), them.id.toString()],
    );
    await t.query(
      `DELETE FROM friendships
        WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
      [me.toString(), them.id.toString()],
    );
  });
  return true;
}

export async function unblock(db: Db, me: bigint, name: string): Promise<void> {
  const them = await findByName(db, name);
  if (!them) return;
  await db.query(`DELETE FROM player_blocks WHERE blocker_id = $1 AND blocked_id = $2`, [
    me.toString(),
    them.id.toString(),
  ]);
}

/** Report a player (optionally a specific message of theirs) for human review. */
export async function report(
  db: Db,
  me: bigint,
  name: string,
  reason: string,
  messageId?: bigint,
): Promise<boolean> {
  const them = await findByName(db, name);
  const why = cleanBody(reason)?.slice(0, 300);
  if (!them || them.id === me || !why) return false;
  // A message can only be reported by its recipient.
  let mid: string | null = null;
  if (messageId !== undefined) {
    const m = await db.query(
      `SELECT 1 FROM direct_messages WHERE id = $1 AND sender_id = $2 AND recipient_id = $3`,
      [messageId.toString(), them.id.toString(), me.toString()],
    );
    if (m.rowCount) mid = messageId.toString();
  }
  await db.query(
    `INSERT INTO player_reports (reporter_id, reported_id, message_id, reason) VALUES ($1, $2, $3, $4)`,
    [me.toString(), them.id.toString(), mid, why],
  );
  return true;
}
