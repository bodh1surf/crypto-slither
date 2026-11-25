import { describe, expect, it } from 'vitest';
import {
  Rng,
  SPAWN_LAST_DEATH_EXCLUSION,
  SPAWN_LOOKAHEAD_TICKS_MIN,
  SPAWN_MIN_CLEARANCE,
  SPAWN_PROTECTION_TICKS,
  SPAWN_WALL_MARGIN_FRACTION,
  WALL_CONTRACT_TICKS,
  WALL_GROW_TICKS,
  createBody,
} from '@arena/shared';
import { Wall, wallTargetFor } from '../src/game/wall.js';
import { checkHeading, chooseSpawn, inChargeLane, type BodyRef } from '../src/game/spawn.js';
import { joinPlayer, makeArena } from './helpers.js';

const body = (x: number, y: number, angle: number, mass = 400): BodyRef => ({
  points: createBody(x, y, angle, mass),
  angle,
  mass,
});

describe('wall', () => {
  it('target grows with alive players', () => {
    expect(wallTargetFor(0)).toBeLessThan(wallTargetFor(4));
    expect(wallTargetFor(4)).toBeLessThan(wallTargetFor(16));
  });

  it('grows smoothly over the grow window', () => {
    const w = new Wall(0);
    const r0 = w.radius;
    w.update(4);
    expect(w.radius).toBeGreaterThan(r0);
    expect(w.radius).toBeLessThan(wallTargetFor(4));
    for (let i = 1; i < WALL_GROW_TICKS; i++) w.update(4);
    expect(w.radius).toBeCloseTo(wallTargetFor(4));
  });

  it('contracts over about 4 seconds after a death', () => {
    const w = new Wall(8);
    expect(w.radius).toBe(wallTargetFor(8));
    w.onPlayerRemoved(7);
    for (let i = 0; i < WALL_CONTRACT_TICKS - 1; i++) {
      w.update(7);
      expect(w.radius).toBeGreaterThan(wallTargetFor(7));
    }
    w.update(7);
    expect(w.radius).toBeCloseTo(wallTargetFor(7), 6);
    expect(w.contracting).toBe(false);
    expect(WALL_CONTRACT_TICKS).toBe(80);
  });

  it('arena wall follows alive count and contracts after a death', () => {
    const { arena, sessions } = makeArena(4);
    const ps = Array.from({ length: 6 }, (_, i) => joinPlayer(arena, sessions, `p${i}`));
    for (const p of ps) arena.spawn(p.player);
    for (let i = 0; i < WALL_GROW_TICKS + 2; i++) arena.tick();
    const alive = arena.snakes.size;
    expect(arena.wall.radius).toBeCloseTo(wallTargetFor(alive));
    const big = arena.wall.radius;
    // Kill one by driving it into the wall.
    const victim = [...arena.snakes.values()][0]!;
    victim.protectedUntil = 0;
    victim.motion.points = createBody(big + 50, 0, 0, 100);
    arena.tick();
    expect(arena.snakes.size).toBe(alive - 1);
    for (let i = 0; i < WALL_CONTRACT_TICKS + 1; i++) arena.tick();
    expect(arena.wall.radius).toBeLessThan(big);
  });
});

describe('spawn', () => {
  const R = 3000;

  it('every chosen point is at least 15% of the radius in from the wall', () => {
    for (let s = 0; s < 300; s++) {
      const c = chooseSpawn({ wallRadius: R, bodies: [], lastDeath: null }, new Rng(s));
      expect(Math.hypot(c.x, c.y)).toBeLessThanOrEqual(R * (1 - SPAWN_WALL_MARGIN_FRACTION) + 1e-6);
      expect(c.fallback).toBe(false);
    }
  });

  it('keeps 250px clearance from every body when room exists', () => {
    const bodies = [body(0, 0, 0, 2000), body(800, 800, Math.PI, 800), body(-900, 400, 1, 800)];
    for (let s = 0; s < 200; s++) {
      const c = chooseSpawn({ wallRadius: R, bodies, lastDeath: null }, new Rng(s));
      expect(c.fallback).toBe(false);
      expect(c.clearance).toBeGreaterThanOrEqual(SPAWN_MIN_CLEARANCE);
    }
  });

  it('chosen heading never faces the wall, a nearby body, or a larger snake head-on', () => {
    const bodies = [
      body(0, 0, 0, 2000),
      body(900, -500, Math.PI / 2, 900),
      body(-700, 900, -2, 900),
    ];
    for (let s = 0; s < 200; s++) {
      const ctx = { wallRadius: R, bodies, lastDeath: null };
      const c = chooseSpawn(ctx, new Rng(s));
      if (c.fallback) continue;
      expect(checkHeading(c.x, c.y, c.angle, SPAWN_LOOKAHEAD_TICKS_MIN, ctx).ok).toBe(true);
    }
  });

  it('checkHeading rejects facing the wall, a body within 30 degrees, and a larger head-on', () => {
    const ctx = { wallRadius: 2000, bodies: [] as BodyRef[], lastDeath: null };
    expect(checkHeading(1700, 0, 0, 30, ctx).reason).toBe('wall');
    expect(checkHeading(1500, 0, Math.PI, 30, ctx).ok).toBe(true);
    const withBody = { ...ctx, bodies: [body(0, 200, Math.PI / 2, 100)] };
    expect(checkHeading(0, 0, Math.PI / 2 + 0.2, 30, withBody).reason).toBe('body');
    // A larger snake 600px ahead, pointing back at us.
    const bigAhead = { ...ctx, bodies: [{ points: [600, 0], angle: Math.PI, mass: 5000 }] };
    expect(checkHeading(0, 0, 0, 30, bigAhead).ok).toBe(false);
  });

  it('never spawns near the player’s own last death', () => {
    for (let s = 0; s < 200; s++) {
      const lastDeath = { x: 100, y: 100 };
      const c = chooseSpawn({ wallRadius: 900, bodies: [], lastDeath }, new Rng(s));
      expect(Math.hypot(c.x - lastDeath.x, c.y - lastDeath.y)).toBeGreaterThanOrEqual(
        SPAWN_LAST_DEATH_EXCLUSION,
      );
    }
  });

  it('penalises candidates in a head’s forward charge lane', () => {
    const hunter = body(-1500, 0, 0, 1500);
    expect(inChargeLane(-800, 0, [hunter])).toBe(true);
    expect(inChargeLane(-800, 600, [hunter])).toBe(false);
    let inLane = 0;
    for (let s = 0; s < 200; s++) {
      const c = chooseSpawn({ wallRadius: R, bodies: [hunter], lastDeath: null }, new Rng(s));
      if (inChargeLane(c.x, c.y, [hunter])) inLane++;
    }
    expect(inLane).toBeLessThan(10);
  });

  it('falls back to the highest-clearance point when nothing qualifies', () => {
    // Pack a small arena with bodies so no candidate has 250px clearance.
    const bodies: BodyRef[] = [];
    for (let x = -800; x <= 800; x += 150)
      for (let y = -800; y <= 800; y += 150) bodies.push(body(x, y, 0, 40));
    const c = chooseSpawn({ wallRadius: 1000, bodies, lastDeath: null }, new Rng(1));
    expect(c.fallback).toBe(true);
    expect(c.clearance).toBeLessThan(SPAWN_MIN_CLEARANCE);
  });

  it('is deterministic for a given seed', () => {
    const ctx = { wallRadius: R, bodies: [body(0, 0, 0)], lastDeath: null };
    expect(chooseSpawn(ctx, new Rng(77))).toEqual(chooseSpawn(ctx, new Rng(77)));
  });

  it('a new arena snake is protected for 1.5s', () => {
    const { arena, sessions } = makeArena(2);
    const p = joinPlayer(arena, sessions);
    const sn = arena.spawn(p.player);
    expect(arena.isProtected(sn)).toBe(true);
    for (let i = 0; i < SPAWN_PROTECTION_TICKS; i++) arena.tick();
    expect(arena.isProtected(sn)).toBe(false);
  });
});
