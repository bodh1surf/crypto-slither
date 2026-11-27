import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASHOUT_TICKS, createBody, levelOf, xpForLevel, xpForLife } from '@arena/shared';
import { LogAlertSink } from '../src/alerts.js';
import {
  accountProgress,
  Leaderboard,
  recordLife,
  setLeaderboardVisibility,
} from '../src/auth/progress.js';
import { tx, type Db } from '../src/db/db.js';
import { Arena } from '../src/game/arena.js';
import { ensurePlayerAccount, postEntry, L } from '../src/ledger/ledger.js';
import { SessionManager } from '../src/net/sessions.js';
import { freshDb } from './db-helpers.js';
import { FakeConn, silentLog } from './helpers.js';

describe('XP and levels', () => {
  it('awards XP for playing, kills, time alive and cashing out, capped per game', () => {
    expect(xpForLife({ kills: 0, secondsAlive: 0, cashedOut: false })).toBe(10);
    expect(xpForLife({ kills: 2, secondsAlive: 65, cashedOut: true })).toBe(10 + 40 + 6 + 25);
    expect(xpForLife({ kills: 100, secondsAlive: 99999, cashedOut: true })).toBe(500);
  });

  it('levels follow 0, 100, 300, 600 ... XP', () => {
    expect([1, 2, 3, 4].map(xpForLevel)).toEqual([0, 100, 300, 600]);
    expect(levelOf(0)).toEqual({ level: 1, into: 0, span: 100 });
    expect(levelOf(250)).toEqual({ level: 2, into: 150, span: 200 });
    expect(levelOf(300).level).toBe(3);
  });
});

describe('arena life hook', () => {
  it('reports deaths, full cashouts and server faults for paid snakes only', () => {
    const ended: { accountId: bigint; cashedOut: boolean; kills: number }[] = [];
    const sessions = new SessionManager();
    const arena = new Arena({
      id: 'x',
      seed: 1,
      log: silentLog,
      onLifeEnded: (i) => ended.push(i),
    });
    const join = (acct: string | undefined) => {
      const { player } = sessions.attach(new FakeConn(), 'p', undefined, acct);
      arena.join(player, false);
      return player;
    };
    const paid = (id: bigint) => {
      const sn = arena.spawn(join(`acct:${id.toString()}`), undefined, id);
      sn.protectedUntil = Number.MAX_SAFE_INTEGER;
      sn.motion.points = createBody(0, 0, 0, 100);
      return sn;
    };
    const guest = arena.spawn(join(undefined)); // play value, no account: never reported
    guest.protectedUntil = 0;
    guest.motion.points = createBody(arena.wall.radius + 50, 0, 0, 100);
    const a = paid(1n);
    arena.control(a.player, { t: 'cashout' });
    for (let i = 0; i < CASHOUT_TICKS; i++) arena.tick();
    const b = paid(2n);
    b.protectedUntil = 0;
    b.motion.points = createBody(arena.wall.radius + 50, 0, 0, 100);
    arena.tick();
    paid(3n);
    arena.shutdown('test');
    expect(ended.map((e) => [e.accountId, e.cashedOut])).toEqual([
      [1n, true],
      [2n, false],
      [3n, false],
    ]);
  });
});

describe('leaderboard', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const alerts = new LogAlertSink(silentLog, undefined, 0);
  beforeAll(async () => {
    ({ db, drop } = await freshDb());
  });
  afterAll(async () => {
    await drop();
  });

  async function player(name: string): Promise<bigint> {
    const r = await db.query<{ id: bigint }>(
      `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip)
       VALUES ($1, 'x', $2, '127.0.0.1', now(), '127.0.0.1') RETURNING id`,
      [`${randomUUID()}@t.local`, name],
    );
    await ensurePlayerAccount(db, r.rows[0]!.id);
    return r.rows[0]!.id;
  }
  /** Book a stake and a cashout exactly as the treasury does (same memo shape). */
  async function game(id: bigint, stake: bigint, net: bigint): Promise<void> {
    await tx(db, (t) =>
      postEntry(t, {
        kind: 'stake',
        correlationId: randomUUID(),
        memo: { accountId: id, stake },
        postings: [
          { code: L.fxUsd, currency: 'USD', amount: stake },
          { code: L.inPlay, currency: 'USD', amount: -stake },
        ],
      }),
    );
    if (net > 0n) {
      await tx(db, (t) =>
        postEntry(t, {
          kind: 'cashout',
          correlationId: randomUUID(),
          memo: { accountId: id.toString(), gross: net.toString(), rake: '0', net: net.toString() },
          postings: [
            { code: L.inPlay, currency: 'USD', amount: net },
            { code: L.player(id), currency: 'USD', amount: -net },
          ],
        }),
      );
    }
  }

  it('ranks net winnings from the ledger, hides losers and hidden players, shows names only', async () => {
    const ace = await player('Ace');
    const bob = await player('Bob');
    const cal = await player('Cal');
    await game(ace, 100n, 900n); // +8.00
    await game(bob, 100n, 300n); // +2.00
    await game(cal, 100n, 0n); // -1.00
    const board = await new Leaderboard(db, alerts, silentLog, 0).get('all');
    expect(board.rows.map((r) => [r.name, r.winningsCents])).toEqual([
      ['Ace', '800'],
      ['Bob', '200'],
    ]);
    expect(JSON.stringify(board)).not.toMatch(/@t\.local/);
    await setLeaderboardVisibility(db, ace, false);
    const after = await new Leaderboard(db, alerts, silentLog, 0).get('all');
    expect(after.rows.map((r) => r.name)).toEqual(['Bob']);
  });

  it('records XP and stats per game and flags improbable top players for review', async () => {
    const pro = await player('Pro');
    await game(pro, 100n, 10_000n);
    for (let i = 0; i < 25; i++)
      await recordLife(db, pro, { kills: 1, secondsAlive: 30, cashedOut: true });
    const p = await accountProgress(db, pro);
    expect(p.gamesPlayed).toBe(25);
    expect(p.cashouts).toBe(25);
    expect(p.xp).toBe(25 * (10 + 20 + 3 + 25));
    await new Leaderboard(db, alerts, silentLog, 0).get('all');
    await new Promise((r) => setTimeout(r, 100));
    expect(
      alerts.raised.some((a) => a.kind === 'leaderboard_review' && a.details['name'] === 'Pro'),
    ).toBe(true);
  });
});
