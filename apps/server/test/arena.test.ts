import { describe, expect, it } from 'vitest';
import {
  DISCONNECT_GRACE_TICKS,
  MAX_INPUT_QUEUE,
  ORB_LIFETIME_TICKS,
  PLAY_VALUE_CENTS,
  Rng,
  SPAWN_PROTECTION_TICKS,
  SPEED_PER_TICK,
  createBody,
  cents,
} from '@arena/shared';
import type { Arena, Snake } from '../src/game/arena.js';
import { assertConserved, FakeConn, joinPlayer, makeArena } from './helpers.js';

/** Spawn a snake and place it exactly, unprotected. */
function place(_arena: Arena, snake: Snake, x: number, y: number, angle: number, mass = 300): void {
  snake.motion.points = createBody(x, y, angle, mass);
  snake.motion.angle = angle;
  snake.motion.mass = mass;
  snake.lastIntent = { seq: 0, angle, boost: false };
  snake.protectedUntil = 0;
}

function setup(n: number, seed = 1) {
  const { arena, sessions } = makeArena(seed);
  const ps = Array.from({ length: n }, (_, i) => {
    const j = joinPlayer(arena, sessions, `p${i}`);
    const snake = arena.spawn(j.player);
    return { ...j, snake };
  });
  return { arena, sessions, ps };
}

describe('spawn shield', () => {
  it('lasts 1.5 s and makes the snake intangible', () => {
    const { arena, ps } = setup(2);
    const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
    place(arena, b.snake, 200, 0, 0);
    b.snake.protectedUntil = arena.tickNo + SPAWN_PROTECTION_TICKS;
    place(arena, a.snake, 100, 30, -Math.PI / 2);
    arena.tick();
    arena.tick();
    // b is intangible, so a passes through.
    expect(arena.snakes.has(a.snake.id)).toBe(true);
    expect(SPAWN_PROTECTION_TICKS).toBe(30);
  });

  it('a freshly spawned snake is shielded, and boosting ends it early', () => {
    const { arena, sessions } = makeArena(4);
    const p = joinPlayer(arena, sessions);
    const sn = arena.spawn(p.player);
    expect(arena.isProtected(sn)).toBe(true);
    sn.motion.mass = 500; // long enough to boost (a brand-new snake is too short)
    arena.input(p.player, { seq: 1, angle: sn.motion.angle, boost: true });
    arena.tick();
    expect(arena.isProtected(sn)).toBe(false);
  });
});

describe('collision', () => {
  it('head into another body kills the attacker and credits the body owner', () => {
    const { arena, ps } = setup(2);
    const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
    // b lies along the x axis facing +x; a comes down onto b's mid-body.
    place(arena, b.snake, 200, 0, 0);
    place(arena, a.snake, 100, 30, -Math.PI / 2);
    arena.tick();
    arena.tick();
    expect(arena.snakes.has(a.snake.id)).toBe(false);
    expect(arena.snakes.has(b.snake.id)).toBe(true);
    expect(b.snake.kills).toBe(1);
    const died = a.conn.last('died');
    expect(died?.reason).toBe('body');
    expect(died?.killer).toBe('p1');
    expect(died?.valueCents).toBe(PLAY_VALUE_CENTS.toString());
    assertConserved(arena);
    expect(arena.audit().inOrbs).toBe(PLAY_VALUE_CENTS);
  });

  it('own body never kills', () => {
    const { arena, ps } = setup(1);
    const a = ps[0]!;
    place(arena, a.snake, 0, 0, 0, 2000);
    // Turn hard every tick: the snake circles through its own body.
    for (let i = 1; i <= 100; i++)
      arena.input(a.player, { seq: i, angle: a.snake.motion.angle + 1, boost: false });
    for (let i = 0; i < 100; i++) arena.tick();
    expect(arena.snakes.has(a.snake.id)).toBe(true);
  });

  it('head-on: larger snake survives and is credited', () => {
    const { arena, ps } = setup(2);
    const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
    place(arena, a.snake, -20, 0, 0, 400);
    place(arena, b.snake, 20, 0, Math.PI, 300);
    arena.tick();
    expect(arena.snakes.has(a.snake.id)).toBe(true);
    expect(arena.snakes.has(b.snake.id)).toBe(false);
    expect(b.conn.last('died')?.reason).toBe('headOn');
    expect(a.snake.kills).toBe(1);
    assertConserved(arena);
  });

  it('head-on tie is decided by a seeded, reproducible draw', () => {
    const winners = new Set<number>();
    for (let run = 0; run < 2; run++) {
      const { arena, ps } = setup(2, 99);
      const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
      place(arena, a.snake, -20, 0, 0, 300);
      place(arena, b.snake, 20, 0, Math.PI, 300);
      arena.tick();
      expect(arena.snakes.size).toBe(1);
      winners.add([...arena.snakes.keys()][0]!);
    }
    expect(winners.size).toBe(1);
  });

  it('wall kills unprotected snakes; protection includes wall immunity', () => {
    const { arena, ps } = setup(2);
    const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
    place(arena, a.snake, arena.wall.radius - 5, 0, 0);
    place(arena, b.snake, -(arena.wall.radius - 5), 0, Math.PI);
    b.snake.protectedUntil = arena.tickNo + 100;
    arena.tick();
    expect(a.conn.last('died')?.reason).toBe('wall');
    expect(arena.snakes.has(b.snake.id)).toBe(true);
  });
});

describe('movement and anti-cheat', () => {
  it('flooding inputs cannot buy extra movement', () => {
    const { arena, ps } = setup(1);
    const a = ps[0]!;
    place(arena, a.snake, 0, 0, 0, 100);
    for (let i = 1; i <= 50; i++) arena.input(a.player, { seq: i, angle: 0, boost: false });
    arena.tick();
    expect(a.snake.motion.points[0]).toBeCloseTo(SPEED_PER_TICK);
    expect(a.player.telemetry.droppedInputs).toBe(50 - MAX_INPUT_QUEUE);
  });

  it('rejects stale and replayed seqs', () => {
    const { arena, ps } = setup(1);
    const a = ps[0]!;
    arena.input(a.player, { seq: 5, angle: 0, boost: false });
    arena.input(a.player, { seq: 5, angle: 0, boost: false });
    arena.input(a.player, { seq: 3, angle: 0, boost: false });
    expect(a.player.telemetry.malformed).toBe(2);
  });

  it('boost burns length, never value', () => {
    const { arena, ps } = setup(1);
    const a = ps[0]!;
    place(arena, a.snake, 0, 0, 0, 300);
    for (let i = 1; i <= 20; i++) arena.input(a.player, { seq: i, angle: 0, boost: true });
    for (let i = 0; i < 20; i++) arena.tick();
    expect(a.snake.motion.mass).toBeLessThan(300);
    expect(a.snake.value).toBe(PLAY_VALUE_CENTS);
  });
});

describe('gold', () => {
  it('collecting an orb adds its value', () => {
    const { arena, ps } = setup(2);
    const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
    place(arena, b.snake, 200, 0, 0);
    place(arena, a.snake, 100, 30, -Math.PI / 2);
    arena.tick();
    arena.tick();
    expect(arena.snakes.has(a.snake.id)).toBe(false);
    // Orbs are resent every few ticks; let one go out, then teleport b onto each orb.
    for (let i = 0; i < 3; i++) arena.tick();
    for (const o of [...b.conn.lastOrbs]) {
      place(arena, b.snake, o.x, o.y, 0);
      arena.tick();
    }
    expect(b.snake.value).toBe(PLAY_VALUE_CENTS * 2n);
    assertConserved(arena);
  });

  it('uncollected orbs expire after 5 minutes into the house', () => {
    const { arena, ps } = setup(2);
    const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
    place(arena, b.snake, 200, 0, 0);
    place(arena, a.snake, 100, 30, -Math.PI / 2);
    arena.tick();
    arena.tick();
    // Park b away from the orbs, safely circling.
    place(arena, b.snake, -800, 0, Math.PI / 2);
    b.snake.protectedUntil = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < ORB_LIFETIME_TICKS + 2; i++) {
      arena.input(b.player, { seq: i + 1, angle: b.snake.motion.angle + 0.05, boost: false });
      arena.tick();
    }
    const audit = arena.audit();
    expect(audit.inOrbs).toBe(0n);
    expect(audit.houseExpired).toBe(PLAY_VALUE_CENTS);
    assertConserved(arena);
  });
});

describe('sessions and disconnect', () => {
  it('a disconnected snake stops where it is, then dies after 30s', () => {
    const { arena, sessions, ps } = setup(1);
    const a = ps[0]!;
    place(arena, a.snake, 0, 0, 0, 100);
    a.snake.protectedUntil = Number.MAX_SAFE_INTEGER; // isolate from the wall
    sessions.detach(a.player, a.conn, arena.tickNo);
    arena.disconnected(a.player);
    const y0 = a.snake.motion.points[1]!;
    for (let i = 0; i < DISCONNECT_GRACE_TICKS - 1; i++) arena.tick();
    expect(arena.snakes.has(a.snake.id)).toBe(true);
    expect(a.snake.motion.points[1]).toBeCloseTo(y0);
    expect(a.snake.motion.points[0]).toBeCloseTo(0); // did not move
    arena.tick();
    arena.tick();
    expect(arena.snakes.has(a.snake.id)).toBe(false);
    expect(sessions.get(a.player.accountKey)).toBeUndefined();
    assertConserved(arena);
  });

  it('reconnect within the window reclaims the snake', () => {
    const { arena, sessions, ps } = setup(1);
    const a = ps[0]!;
    a.snake.protectedUntil = Number.MAX_SAFE_INTEGER; // isolate from the wall
    sessions.detach(a.player, a.conn, arena.tickNo);
    arena.disconnected(a.player);
    for (let i = 0; i < 100; i++) arena.tick();
    const conn2 = new FakeConn();
    const res = sessions.attach(conn2, 'p0', a.player.accountKey);
    expect(res.resumed).toBe(true);
    arena.join(res.player, true);
    expect(conn2.last('spawned')?.snakeId).toBe(a.snake.id);
    for (let i = 0; i < DISCONNECT_GRACE_TICKS; i++) arena.tick();
    expect(arena.snakes.has(a.snake.id)).toBe(true);
  });

  it('one session per account: a new connection kicks the old one', () => {
    const { sessions, ps } = setup(1);
    const a = ps[0]!;
    const conn2 = new FakeConn();
    sessions.attach(conn2, 'p0', a.player.accountKey);
    expect(a.conn.last('kicked')?.reason).toBe('new_session');
    expect(a.conn.closed?.reason).toBe('new_session');
  });

  it('an unknown token never adopts a client-chosen identity', () => {
    const { sessions } = setup(0);
    const res = sessions.attach(new FakeConn(), 'x', 'A'.repeat(32));
    expect(res.resumed).toBe(false);
    expect(res.player.accountKey).not.toBe('A'.repeat(32));
  });
});

describe('invariants', () => {
  it('value is conserved through a long random melee', () => {
    const { arena, sessions } = makeArena(7);
    const rng = new Rng(123);
    const players = Array.from({ length: 12 }, (_, i) => joinPlayer(arena, sessions, `b${i}`));
    const seqs = new Map<object, number>();
    for (let t = 0; t < 2000; t++) {
      for (const p of players) {
        if (!arena.snakes.size || ![...arena.snakes.values()].some((s) => s.player === p.player)) {
          if (rng.next() < 0.05) arena.control(p.player, { t: 'respawn' });
          continue;
        }
        const s = (seqs.get(p) ?? 0) + 1;
        seqs.set(p, s);
        arena.input(p.player, {
          seq: s,
          angle: rng.range(-Math.PI, Math.PI),
          boost: rng.next() < 0.2,
        });
      }
      arena.tick();
      if (t % 100 === 0) assertConserved(arena);
    }
    assertConserved(arena);
    expect(arena.audit().minted).toBeGreaterThan(12n * PLAY_VALUE_CENTS);
  });

  it('graceful shutdown ends every live snake as a server fault and accounts for all value', () => {
    const { arena, ps } = setup(3);
    for (let i = 0; i < 20; i++) arena.tick();
    const alive = arena.snakes.size;
    const n = arena.shutdown('test');
    expect(n).toBe(alive);
    expect(arena.snakes.size).toBe(0);
    expect(ps[0]!.conn.last('kicked')?.reason).toBe('shutdown');
    assertConserved(arena);
    // Frozen: no further ticks, no respawns.
    arena.control(ps[0]!.player, { t: 'respawn' });
    expect(arena.snakes.size).toBe(0);
    expect(cents(0n)).toBe(0n);
  });
});

describe('spectate', () => {
  it('a dead player watches the richest snake, switches when it is gone, and stops on respawn', () => {
    const { arena, sessions } = makeArena(3);
    const a = joinPlayer(arena, sessions, 'a');
    const b = joinPlayer(arena, sessions, 'b');
    const c = joinPlayer(arena, sessions, 'c');
    const sa = arena.spawn(a.player);
    const sb = arena.spawn(b.player);
    const sc = arena.spawn(c.player);
    sb.value = 500n as typeof sb.value; // richest
    sc.value = 200n as typeof sc.value;
    sb.protectedUntil = sc.protectedUntil = Number.MAX_SAFE_INTEGER;
    sb.motion.points = createBody(300, 0, Math.PI / 2, 100);
    sc.motion.points = createBody(-300, 0, -Math.PI / 2, 100);
    sa.protectedUntil = 0;
    sa.motion.points = createBody(arena.wall.radius + 50, 0, 0, 100);
    arena.tick(); // a dies on the wall: no killer, so the richest is watched
    expect(arena.snakes.has(sa.id)).toBe(false);
    arena.control(a.player, { t: 'spectate' });
    expect(a.conn.last('spectating')).toMatchObject({ snakeId: sb.id, name: 'b' });
    arena.tick();
    expect(a.conn.snaps.at(-1)?.snakes.some((s) => s.id === sb.id)).toBe(true);
    // The watched snake dies: the view moves to the next richest.
    sb.protectedUntil = 0;
    sb.motion.points = createBody(arena.wall.radius + 50, 0, 0, 100);
    arena.tick();
    arena.tick();
    expect(arena.snakes.has(sb.id)).toBe(false);
    expect(a.conn.last('spectating')).toMatchObject({ snakeId: sc.id, name: 'c' });
    // Spectating is only for the dead, and ends with a new life.
    arena.control(c.player, { t: 'spectate' });
    expect(c.conn.last('spectating')).toBeUndefined();
    arena.spawn(a.player);
    const before = a.conn.json.length;
    arena.tick();
    expect(a.conn.json.slice(before).some((m) => m.t === 'spectating')).toBe(false);
  });
});

describe('in-game display', () => {
  it('sends the top ten by value once a second, with each player own rank', () => {
    const { arena, ps } = setup(3);
    const [a, b, c] = ps as [(typeof ps)[0], (typeof ps)[0], (typeof ps)[0]];
    place(arena, a.snake, -400, 0, 0);
    place(arena, b.snake, 0, 300, 0);
    place(arena, c.snake, 400, -300, 0);
    a.snake.value = 300n as typeof a.snake.value;
    b.snake.value = 900n as typeof b.snake.value;
    c.snake.value = 500n as typeof c.snake.value;
    for (let i = 0; i < 20; i++) arena.tick();
    const top = a.conn.last('top');
    expect(top?.rows.map((r) => r.name)).toEqual(['p1', 'p2', 'p0']);
    expect(top?.rows[0]?.valueCents).toBe('900');
    expect(top).toMatchObject({ rank: 3, of: 3 });
    expect(b.conn.last('top')?.rank).toBe(1);
  });

  it('announces kills to everyone in the arena, with what the victim carried', () => {
    const { arena, ps } = setup(3);
    const [a, b, watcher] = ps as [(typeof ps)[0], (typeof ps)[0], (typeof ps)[0]];
    place(arena, watcher.snake, -900, -900, 0);
    place(arena, b.snake, 200, 0, 0);
    place(arena, a.snake, 100, 30, -Math.PI / 2); // a runs into b's body
    arena.tick();
    arena.tick();
    expect(watcher.conn.last('kill')).toEqual({
      t: 'kill',
      killer: 'p1',
      victim: 'p0',
      valueCents: PLAY_VALUE_CENTS.toString(),
    });
  });
});

describe('death screen', () => {
  it('reports how long the snake lived, its kills and the most it carried', () => {
    const { arena, ps } = setup(2);
    const [a, b] = ps as [(typeof ps)[0], (typeof ps)[0]];
    place(arena, b.snake, 200, 0, 0);
    place(arena, a.snake, -300, -400, Math.PI); // well away from b, heading away
    a.snake.kills = 2;
    a.snake.peak = 750n as typeof a.snake.peak; // it once carried more than it does now
    for (let i = 0; i < 40; i++) arena.tick(); // 2 s alive, then put it onto b's body
    place(arena, b.snake, 200, 0, 0);
    place(arena, a.snake, 100, 30, -Math.PI / 2);
    arena.tick();
    arena.tick();
    const died = a.conn.last('died');
    expect(died).toMatchObject({ reason: 'body', kills: 2, peakCents: '750' });
    expect(died?.secondsAlive).toBeGreaterThanOrEqual(2);
  });
});
