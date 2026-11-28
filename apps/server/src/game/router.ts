/**
 * Routes each player to the paid arena or to their own practice arena, and
 * drives every arena from the one fixed-timestep loop.
 *
 * Practice (FLAG_PRACTICE_ARENA, default off): one real player plus bots, same
 * map-size formula as paid, wall contracting 12% slower, cashout
 * countdown active but paying nothing. Sessions are capped because each one
 * is a full arena simulation.
 */
import { randomInt } from 'node:crypto';
import { Chance, type ClientControl, type InputMsg, type PracticeDifficulty } from '@arena/shared';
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

/**
 * How practice bots scale with difficulty: a share of the configured bot count, and of
 * their skill (look-ahead, reaction, aggression). Real-speed is the full configuration.
 */
export const PRACTICE_LEVELS: Record<PracticeDifficulty, { bots: number; skill: number }> = {
  training: { bots: 0.4, skill: 0.35 },
  normal: { bots: 0.7, skill: 0.7 },
  real: { bots: 1, skill: 1 },
};

export class GameRouter implements GameHost {
  private readonly sessions = new Map<Player, Session>();
  private nextId = 1;
  /** Practice outcomes, for tuning bot skill against the paid arena. */
  private practiceEntries = 0;
  private practiceCashouts = 0;

  /** Paid arenas by tier id; `main` is the default ($1). */
  private readonly tiers = new Map<string, Arena>();
  /** Which paid arena each player is in (default: main). */
  private readonly tierOf = new Map<Player, Arena>();

  constructor(
    readonly main: Arena,
    private readonly opts: PracticeOptions,
    private readonly log: Logger,
    /** Additional paid arenas ($10, $100), when their flags are on. */
    others: readonly Arena[] = [],
  ) {
    this.tiers.set(main.tier.id, main);
    for (const a of others) this.tiers.set(a.tier.id, a);
  }

  get tickNo(): number {
    return this.main.tickNo;
  }

  /** Every paid arena (for snapshots, state and reconciliation). */
  get paidArenas(): Arena[] {
    return [...this.tiers.values()];
  }

  private paidOf(p: Player): Arena {
    return this.tierOf.get(p) ?? this.main;
  }

  private arenaOf(p: Player): Arena {
    return this.sessions.get(p)?.arena ?? this.paidOf(p);
  }

  /** Move a player to another stake tier's arena (only while not alive in their current one). */
  private selectTier(p: Player, tierId: string): void {
    const target = this.tiers.get(tierId);
    if (!target) {
      p.send({ t: 'entryRejected', reason: 'tier_unavailable' });
      return;
    }
    const current = this.paidOf(p);
    if (current === target || this.sessions.has(p)) return;
    if (!current.detachPlayer(p)) {
      p.send({ t: 'entryRejected', reason: 'tier_unavailable' }); // alive (or entering) in the current tier
      return;
    }
    if (target === this.main) this.tierOf.delete(p);
    else this.tierOf.set(p, target);
    target.join(p, false);
  }

  tick(): void {
    for (const a of this.tiers.values()) a.tick();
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
    else this.paidOf(p).disconnected(p);
  }

  input(p: Player, m: InputMsg): void {
    this.arenaOf(p).input(p, m);
  }

  control(p: Player, m: ClientControl): void {
    if (m.t === 'practice') return this.start(p, m.difficulty ?? 'normal');
    if (m.t === 'selectTier') return this.selectTier(p, m.tier);
    if (m.t === 'leavePractice') {
      if (this.sessions.has(p)) {
        this.end(p);
        this.paidOf(p).join(p, false);
      }
      return;
    }
    const s = this.sessions.get(p);
    if (s && m.t === 'respawn') this.practiceEntries++;
    this.arenaOf(p).control(p, m);
  }

  private start(p: Player, difficulty: PracticeDifficulty): void {
    if (this.sessions.has(p)) return;
    if (
      !this.opts.enabled ||
      this.sessions.size >= this.opts.maxSessions ||
      !this.paidOf(p).detachPlayer(p)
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
      practiceDifficulty: difficulty,
    });
    const level = PRACTICE_LEVELS[difficulty];
    const bots = makeBots(
      Math.max(3, Math.round(this.opts.bots * level.bots)),
      this.opts.skill * level.skill,
      new Chance(seed),
    );
    for (const b of bots) {
      arena.join(b.player, false);
      arena.spawn(b.player);
    }
    this.sessions.set(p, { arena, bots });
    arena.join(p, false);
    this.log.info(
      { arena: `practice-${this.nextId - 1}`, seed, bots: bots.length, difficulty },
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
    let n = 0;
    for (const a of this.tiers.values()) n += a.shutdown(reason);
    return n;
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
