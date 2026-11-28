import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BIN,
  CASHOUT_TICKS,
  Chance,
  MINIMAP_DELAY_TICKS,
  SKINS,
  WALL_CONTRACT_TICKS,
  createBody,
  decodeMinimap,
  xpForLevel,
  type ServerControl,
} from '@arena/shared';
import { buySkin, equipSkin, equippedSkin, ownedSkins } from '../src/auth/cosmetics.js';
import { tx, type Db } from '../src/db/db.js';
import { Arena } from '../src/game/arena.js';
import { makeBots } from '../src/game/bots.js';
import { GameRouter } from '../src/game/router.js';
import { Wall, wallTargetFor } from '../src/game/wall.js';
import {
  L,
  balanceOf,
  ensurePlayerAccount,
  playerBalanceCents,
  postEntry,
} from '../src/ledger/ledger.js';
import { SessionManager, type Connection } from '../src/net/sessions.js';
import { freshDb } from './db-helpers.js';
import { FakeConn, assertConserved, joinPlayer, makeArena, silentLog } from './helpers.js';

/** A connection that also records minimap frames. */
class MapConn extends FakeConn {
  minimaps: Uint8Array[] = [];
  override sendBinary(d: Uint8Array): void {
    if (d[0] === BIN.minimap) this.minimaps.push(d);
    else super.sendBinary(d);
  }
}

describe('practice wall', () => {
  it('contracts 12% slower than the paid wall (within the 10–15% band)', () => {
    const paid = new Wall(8);
    const practice = new Wall(8, 0.88);
    paid.onPlayerRemoved(7);
    practice.onPlayerRemoved(7);
    let paidTicks = 0;
    let practiceTicks = 0;
    while (paid.radius > wallTargetFor(7) + 1e-6) {
      paid.update(7);
      paidTicks++;
    }
    while (practice.radius > wallTargetFor(7) + 1e-6) {
      practice.update(7);
      practiceTicks++;
    }
    expect(paidTicks).toBe(WALL_CONTRACT_TICKS);
    const ratio = paidTicks / practiceTicks;
    expect(ratio).toBeGreaterThanOrEqual(0.85);
    expect(ratio).toBeLessThanOrEqual(0.9);
  });
});

describe('bots', () => {
  it('play a long practice game: they move, die and respawn, never cash out, and value is conserved', () => {
    const arena = new Arena({ id: 'p', seed: 11, log: silentLog, practice: true });
    const bots = makeBots(15, 0.6, new Chance(11));
    for (const b of bots) {
      arena.join(b.player, false);
      arena.spawn(b.player);
    }
    let maxAlive = 0;
    for (let t = 0; t < 2400; t++) {
      for (const b of bots) b.think(arena);
      arena.tick();
      maxAlive = Math.max(maxAlive, arena.snakes.size);
    }
    expect(maxAlive).toBe(15);
    expect(arena.snakes.size).toBeGreaterThan(5); // they respawn
    expect(arena.audit().cashedOut).toBe(0n); // bots never cash out
    assertConserved(arena);
    // Bot snakes grew by eating.
    expect(Math.max(...[...arena.snakes.values()].map((s) => s.motion.mass))).toBeGreaterThan(100);
  });

  it('bots refuse to cash out even when told to', () => {
    const arena = new Arena({ id: 'p', seed: 1, log: silentLog, practice: true });
    const [bot] = makeBots(1, 0.5, new Chance(1));
    arena.join(bot!.player, false);
    arena.spawn(bot!.player);
    arena.control(bot!.player, { t: 'cashout' });
    for (let i = 0; i < CASHOUT_TICKS + 1; i++) arena.tick();
    expect(arena.audit().cashedOut).toBe(0n);
  });
});

describe('practice routing', () => {
  function setup(enabled = true, maxSessions = 5) {
    const sessions = new SessionManager();
    const main = new Arena({ id: 'usd1', seed: 3, log: silentLog });
    const router = new GameRouter(main, { enabled, maxSessions, bots: 6, skill: 0.5 }, silentLog);
    const join = () => {
      const conn = new MapConn();
      const { player } = sessions.attach(conn, 'h', undefined);
      router.join(player, false);
      return { player, conn };
    };
    return { router, main, join };
  }
  const last = <T extends ServerControl['t']>(c: FakeConn, t: T) => c.last(t);

  it('practice difficulty sets the bot count, and the player is told which one it is', () => {
    const botsFor = (difficulty?: 'training' | 'normal' | 'real') => {
      const { router, join } = setup();
      const a = join();
      router.control(a.player, difficulty ? { t: 'practice', difficulty } : { t: 'practice' });
      const sessions = (router as unknown as { sessions: Map<unknown, { bots: unknown[] }> })
        .sessions;
      return { bots: sessions.get(a.player)?.bots.length, arena: last(a.conn, 'arena') };
    };
    expect(botsFor('training')).toMatchObject({ bots: 3, arena: { difficulty: 'training' } });
    expect(botsFor('normal').bots).toBe(4); // 70% of 6
    expect(botsFor('real').bots).toBe(6);
    expect(botsFor().arena?.difficulty).toBe('normal'); // the default
  });

  it('is refused while the flag is off', () => {
    const { router, join } = setup(false);
    const a = join();
    router.control(a.player, { t: 'practice' });
    expect(last(a.conn, 'entryRejected')?.reason).toBe('practice_unavailable');
  });

  it('moves the player into a bots-only arena: no main snapshots, cashout pays nothing', () => {
    const { router, main, join } = setup();
    const a = join();
    router.control(a.player, { t: 'practice' });
    expect(last(a.conn, 'arena')).toMatchObject({ practice: true, paid: false });
    router.control(a.player, { t: 'respawn' });
    for (let i = 0; i < 100; i++) router.tick();
    // Snapshots come from the practice arena (bots visible), never from the main arena.
    expect(main.snakes.size).toBe(0);
    expect(a.conn.snaps.at(-1)?.snakes.length).toBeGreaterThan(1);
    expect(a.conn.minimaps.length).toBeGreaterThan(0); // practice has the minimap too
    expect(router.stats()['practiceSessions']).toBe(1);
  });

  it('caps concurrent sessions, and ends a session on disconnect or leave', () => {
    const { router, join } = setup(true, 1);
    const a = join();
    const b = join();
    router.control(a.player, { t: 'practice' });
    router.control(b.player, { t: 'practice' });
    expect(last(b.conn, 'entryRejected')?.reason).toBe('practice_unavailable');
    router.control(a.player, { t: 'leavePractice' });
    expect(router.stats()['practiceSessions']).toBe(0);
    expect(last(a.conn, 'arena')?.practice).toBe(false);
    router.control(b.player, { t: 'practice' });
    b.player.conn = null as unknown as Connection | null;
    router.tick();
    expect(router.stats()['practiceSessions']).toBe(0);
  });
});

describe('minimap', () => {
  it('is delayed by 2.5 s, carries a crown on the highest value, and sends no numbers', () => {
    const { arena, sessions } = makeArena(5);
    const conn = new MapConn();
    const { player } = sessions.attach(conn, 'v', undefined);
    arena.join(player, false);
    const others = [joinPlayer(arena, sessions, 'a'), joinPlayer(arena, sessions, 'b')];
    const sa = arena.spawn(others[0]!.player);
    const sb = arena.spawn(others[1]!.player);
    sa.value = 900n as typeof sa.value; // richest
    sb.value = 100n as typeof sb.value;
    sa.protectedUntil = sb.protectedUntil = Number.MAX_SAFE_INTEGER;
    sa.motion.points = createBody(300, 0, Math.PI / 2, 100);
    sb.motion.points = createBody(-300, 0, -Math.PI / 2, 100);
    for (let i = 0; i < MINIMAP_DELAY_TICKS - 1; i++) arena.tick();
    expect(conn.minimaps).toHaveLength(0); // nothing until the delay has passed
    for (let i = 0; i < 40; i++) arena.tick();
    expect(conn.minimaps.length).toBeGreaterThan(0);
    const f = decodeMinimap(conn.minimaps.at(-1)!);
    expect(f?.dots.length).toBe(4);
    expect(f?.crown).toBe(0);
    expect(conn.minimaps.at(-1)!.byteLength).toBe(9 + 4); // header + 2 dots: no values on the wire
  });
});

describe('cosmetics shop', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, drop } = await freshDb());
  });
  afterAll(async () => {
    await drop();
  });

  async function account(fund: bigint): Promise<bigint> {
    const r = await db.query<{ id: bigint }>(
      `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip)
       VALUES ($1, 'x', 'p' || substr(md5($1), 1, 10), '127.0.0.1', now(), '127.0.0.1') RETURNING id`,
      [`${randomUUID()}@t.local`],
    );
    const id = r.rows[0]!.id;
    await ensurePlayerAccount(db, id);
    if (fund > 0n) {
      await tx(db, (t) =>
        postEntry(t, {
          kind: 'test',
          correlationId: randomUUID(),
          postings: [
            { code: L.fxUsd, currency: 'USD', amount: fund },
            { code: L.player(id), currency: 'USD', amount: -fund },
          ],
        }),
      );
    }
    return id;
  }
  const paidSkin = SKINS.find((s) => s.priceCents > 0n)!;

  it('free skins are owned by everyone; paid skins must be bought', async () => {
    const a = await account(0n);
    const owned = await ownedSkins(db, a);
    expect(owned).toContain('classic');
    expect(owned).not.toContain(paidSkin.id);
    expect(await equipSkin(db, a, paidSkin.id)).toBe(false);
    expect(await buySkin(db, a, paidSkin.id, silentLog)).toEqual({
      ok: false,
      error: 'insufficient_balance',
    });
  });

  it('buying debits the balance to cosmetics revenue exactly once, even when clicked twice at once', async () => {
    const a = await account(1000n);
    const before = await balanceOf(db, L.cosmetics);
    const results = await Promise.all([
      buySkin(db, a, paidSkin.id, silentLog),
      buySkin(db, a, paidSkin.id, silentLog),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await playerBalanceCents(db, a)).toBe(1000n - paidSkin.priceCents);
    expect(await balanceOf(db, L.cosmetics)).toBe(before - paidSkin.priceCents);
    expect(await buySkin(db, a, paidSkin.id, silentLog)).toEqual({ ok: true, alreadyOwned: true });
    expect(await equipSkin(db, a, paidSkin.id)).toBe(true);
    expect(await equippedSkin(db, a)).toBe(paidSkin.id);
  });

  it('level rewards unlock from their level, are never sold, and need no grant', async () => {
    const reward = SKINS.find((s) => s.unlockLevel !== undefined)!;
    const a = await account(10_000n);
    expect(await ownedSkins(db, a)).not.toContain(reward.id);
    expect(await buySkin(db, a, reward.id, silentLog)).toEqual({ ok: false, error: 'locked' });
    expect(await equipSkin(db, a, reward.id)).toBe(false);
    expect(await playerBalanceCents(db, a)).toBe(10_000n); // nothing was charged
    await db.query('UPDATE accounts SET xp = $2 WHERE id = $1', [
      a.toString(),
      xpForLevel(reward.unlockLevel!),
    ]);
    expect(await ownedSkins(db, a)).toContain(reward.id);
    expect(await equipSkin(db, a, reward.id)).toBe(true);
    expect(await equippedSkin(db, a)).toBe(reward.id);
  });

  it('rejects unknown skins', async () => {
    const a = await account(1000n);
    expect(await buySkin(db, a, 'nope', silentLog)).toEqual({ ok: false, error: 'unknown_skin' });
  });
});
