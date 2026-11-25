/**
 * Routes each player to the paid arena or to their own practice arena, and
 * drives every arena from the one fixed-timestep loop.
 *
 * Practice (FLAG_PRACTICE_ARENA, default off): one real player plus bots, same
 * map-size formula as paid, wall contracting 12% slower, no minimap, cashout
 * countdown active but paying nothing. Sessions are capped because each one
 * is a full arena simulation.
 */
import { randomInt } from 'node:crypto';
import { Chance, type ClientControl, type InputMsg } from '@arena/shared';
import type { Logger } from '../logger.js';
import type { Player } from '../net/sessions.js';
import { Arena } from './arena.js';
import { makeBots, type Bot } from './bots.js';
import type { GameHost } from './host.js';

export interface PracticeOptions {
  enabled: boolean;
  maxSessions: number;
  bots: number;
  /** 0..1; tune until practice and paid cashout rates are within 10 points. */
  skill: number;
}

interface Session {
  arena: Arena;
  bots: Bot[];
}

export class GameRouter implements GameHost {
  private readonly sessions = new Map<Player, Session>();
  private nextId = 1;
  /** Practice outcomes, for tuning bot skill against the paid arena. */
  private practiceEntries = 0;
  private practiceCashouts = 0;

  constructor(
    readonly main: Arena,
    private readonly opts: PracticeOptions,
    private readonly log: Logger,
  ) {}

  get tickNo(): number {
    return this.main.tickNo;
  }

  private arenaOf(p: Player): Arena {
    return this.sessions.get(p)?.arena ?? this.main;
  }

  tick(): void {
    this.main.tick();
    for (const [p, s] of this.sessions) {
      if (!p.conn) {
        this.end(p); // practice does not wait for reconnects
        continue;
      }
      for (const b of s.bots) b.think(s.arena);
      const before = s.arena.audit().cashedOut;
      s.arena.tick();
      if (s.arena.audit().cashedOut > before) this.practiceCashouts++;
    }
  }

  join(p: Player, resumed: boolean): void {
    this.arenaOf(p).join(p, resumed);
  }

  disconnected(p: Player): void {
    if (this.sessions.has(p)) this.end(p);
    else this.main.disconnected(p);
  }

  input(p: Player, m: InputMsg): void {
    this.arenaOf(p).input(p, m);
  }

  control(p: Player, m: ClientControl): void {
    if (m.t === 'practice') return this.start(p);
    if (m.t === 'leavePractice') {
      if (this.sessions.has(p)) {
        this.end(p);
        this.main.join(p, false);
      }
      return;
    }
    const s = this.sessions.get(p);
    if (s && m.t === 'respawn') this.practiceEntries++;
    this.arenaOf(p).control(p, m);
  }

  private start(p: Player): void {
    if (this.sessions.has(p)) return;
    if (
      !this.opts.enabled ||
      this.sessions.size >= this.opts.maxSessions ||
      !this.main.detachPlayer(p)
    ) {
      p.send({ t: 'entryRejected', reason: 'practice_unavailable' });
      return;
    }
    const seed = randomInt(0, 0xffffffff);
    const arena = new Arena({
      id: `practice-${this.nextId++}`,
      seed,
      log: this.log,
      practice: true,
    });
    const bots = makeBots(this.opts.bots, this.opts.skill, new Chance(seed));
    for (const b of bots) {
      arena.join(b.player, false);
      arena.spawn(b.player);
    }
    this.sessions.set(p, { arena, bots });
    arena.join(p, false);
    this.log.info(
      { arena: `practice-${this.nextId - 1}`, seed, bots: bots.length },
      'practice session started',
    );
  }

  private end(p: Player): void {
    const s = this.sessions.get(p);
    if (!s) return;
    s.arena.dispose();
    this.sessions.delete(p);
  }

  shutdown(reason: string): number {
    for (const p of [...this.sessions.keys()]) this.end(p);
    return this.main.shutdown(reason);
  }

  stats(): Record<string, number> {
    return {
      ...this.main.stats(),
      practiceSessions: this.sessions.size,
      practiceCashoutRatePct: this.practiceEntries
        ? Math.round((1000 * this.practiceCashouts) / this.practiceEntries) / 10
        : 0,
    };
  }
}
