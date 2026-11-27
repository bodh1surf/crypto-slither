/**
 * Player progression and the public leaderboard.
 *
 * Winnings are derived from the ledger itself (stake, cashout and fault-refund
 * journal entries), so the board can never disagree with real money movement.
 * net winnings = cashed out (after fee) + fault refunds - stakes.
 * Only display names are shown, never emails or ids, and players can hide
 * themselves (show_on_leaderboard).
 *
 * Spec 11: "statistical flags on leaderboard top; human review". Top players
 * with an improbable cashout rate raise a review alert; enforcement stays a
 * human decision.
 */
import { xpForLife, type LifeSummary } from '@arena/shared';
import type { AlertSink } from '../alerts.js';
import type { Db, Queryable } from '../db/db.js';
import type { Logger } from '../logger.js';

export type Period = 'all' | 'week';

export interface BoardRow {
  rank: number;
  name: string;
  winningsCents: string;
  xp: number;
}

export interface Board {
  period: Period;
  players: number;
  rows: BoardRow[];
  generatedAt: string;
}

/** A review is raised for a top player with at least this many games and this cashout share. */
const REVIEW_MIN_GAMES = 20;
const REVIEW_CASHOUT_SHARE = 0.8;
const BOARD_SIZE = 20;

export async function recordLife(
  db: Queryable,
  accountId: bigint,
  l: LifeSummary,
): Promise<number> {
  const xp = xpForLife(l);
  await db.query(
    `UPDATE accounts SET xp = xp + $2, games_played = games_played + 1, kills = kills + $3,
            cashouts = cashouts + $4 WHERE id = $1`,
    [accountId.toString(), xp, Math.max(0, l.kills), l.cashedOut ? 1 : 0],
  );
  return xp;
}

export async function setLeaderboardVisibility(
  db: Queryable,
  accountId: bigint,
  show: boolean,
): Promise<void> {
  await db.query('UPDATE accounts SET show_on_leaderboard = $2 WHERE id = $1', [
    accountId.toString(),
    show,
  ]);
}

export async function accountProgress(
  db: Queryable,
  accountId: bigint,
): Promise<{
  xp: number;
  gamesPlayed: number;
  kills: number;
  cashouts: number;
  showOnLeaderboard: boolean;
}> {
  const r = await db.query<{
    xp: bigint;
    games_played: bigint;
    kills: bigint;
    cashouts: bigint;
    show_on_leaderboard: boolean;
  }>('SELECT xp, games_played, kills, cashouts, show_on_leaderboard FROM accounts WHERE id = $1', [
    accountId.toString(),
  ]);
  const row = r.rows[0];
  return {
    xp: Number(row?.xp ?? 0n),
    gamesPlayed: Number(row?.games_played ?? 0n),
    kills: Number(row?.kills ?? 0n),
    cashouts: Number(row?.cashouts ?? 0n),
    showOnLeaderboard: row?.show_on_leaderboard ?? true,
  };
}

export class Leaderboard {
  private cache = new Map<Period, { at: number; board: Board }>();

  constructor(
    private readonly db: Db,
    private readonly alerts: AlertSink,
    private readonly log: Logger,
    private readonly ttlMs = 60_000,
  ) {}

  async get(period: Period): Promise<Board> {
    const hit = this.cache.get(period);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.board;
    const board = await this.compute(period);
    this.cache.set(period, { at: Date.now(), board });
    if (period === 'all')
      void this.reviewTop().catch((err: unknown) =>
        this.log.warn({ err }, 'leaderboard review failed'),
      );
    return board;
  }

  private async compute(period: Period): Promise<Board> {
    const since = period === 'week' ? new Date(Date.now() - 7 * 86_400_000) : null;
    const r = await this.db.query<{ display_name: string; winnings: bigint; xp: bigint }>(
      `WITH s AS (
         SELECT (memo->>'accountId')::BIGINT AS account_id,
                SUM(CASE kind
                      WHEN 'stake' THEN -(memo->>'stake')::NUMERIC
                      WHEN 'cashout' THEN (memo->>'net')::NUMERIC
                      WHEN 'fault_refund' THEN (memo->>'amount')::NUMERIC
                      ELSE 0 END)::NUMERIC(30,0) AS winnings
           FROM journal_entries
          WHERE kind IN ('stake', 'cashout', 'fault_refund')
            AND ($1::TIMESTAMPTZ IS NULL OR created_at >= $1)
          GROUP BY 1)
       SELECT a.display_name, s.winnings, a.xp
         FROM s JOIN accounts a ON a.id = s.account_id
        WHERE a.show_on_leaderboard AND a.status = 'active' AND s.winnings > 0
        ORDER BY s.winnings DESC, a.id
        LIMIT ${BOARD_SIZE}`,
      [since],
    );
    const players = await this.db.query<{ n: bigint }>(
      `SELECT count(*)::INT8 AS n FROM accounts WHERE status = 'active'`,
    );
    return {
      period,
      players: Number(players.rows[0]?.n ?? 0n),
      rows: r.rows.map((x, i) => ({
        rank: i + 1,
        name: x.display_name,
        winningsCents: x.winnings.toString(),
        xp: Number(x.xp),
      })),
      generatedAt: new Date().toISOString(),
    };
  }

  /** Improbable results near the top go to human review (never automatic enforcement). */
  private async reviewTop(): Promise<void> {
    const r = await this.db.query<{
      id: bigint;
      display_name: string;
      games_played: bigint;
      cashouts: bigint;
    }>(
      `WITH s AS (
         SELECT (memo->>'accountId')::BIGINT AS account_id,
                SUM(CASE kind WHEN 'stake' THEN -(memo->>'stake')::NUMERIC WHEN 'cashout' THEN (memo->>'net')::NUMERIC ELSE 0 END) AS w
           FROM journal_entries WHERE kind IN ('stake', 'cashout') GROUP BY 1)
       SELECT a.id, a.display_name, a.games_played, a.cashouts
         FROM s JOIN accounts a ON a.id = s.account_id
        WHERE s.w > 0 ORDER BY s.w DESC LIMIT 10`,
    );
    for (const a of r.rows) {
      const games = Number(a.games_played);
      const share = games > 0 ? Number(a.cashouts) / games : 0;
      if (games >= REVIEW_MIN_GAMES && share >= REVIEW_CASHOUT_SHARE) {
        this.alerts.raise('leaderboard_review', a.id.toString(), {
          accountId: a.id,
          name: a.display_name,
          gamesPlayed: games,
          cashoutShare: Math.round(share * 100) / 100,
        });
      }
    }
  }
}
