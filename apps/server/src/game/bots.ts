/**
 * Server-side practice bots. A bot is an ordinary Player whose connection
 * discards everything; a brain turns arena state into the same intents a
 * client would send, so bots obey identical physics, caps and collisions.
 * Bots exist only in practice arenas and never cash out.
 *
 * Skill (0..1) sets look-ahead, reaction, steering noise and aggression;
 * it is the knob for matching practice and paid cashout rates (spec section 6).
 */
import { CHANCE_STREAMS, type Chance, type Rng } from '@arena/shared';
import type { Arena } from './arena.js';
import { Player, type Connection } from '../net/sessions.js';

const nullConn: Connection = {
  ip: 'bot',
  sendBinary: () => {},
  sendJson: () => {},
  close: () => {},
};

const BOT_NAMES = [
  'Viper',
  'Mamba',
  'Krait',
  'Taipan',
  'Cobra',
  'Adder',
  'Boa',
  'Racer',
  'Asp',
  'Python',
  'Rattler',
  'Sidewinder',
  'Copperhead',
  'Kingsnake',
  'Garter',
];

export class Bot {
  readonly player: Player;
  private seq = 0;
  private wander: number;
  private respawnAt = 0;

  constructor(
    idx: number,
    private readonly skill: number,
    private readonly rng: Rng,
  ) {
    this.player = new Player(
      `bot:${idx}:${rng.nextU32()}`,
      BOT_NAMES[idx % BOT_NAMES.length] ?? 'Bot',
      nullConn,
    );
    this.player.isBot = true;
    this.wander = rng.range(-Math.PI, Math.PI);
  }

  /** Decide this tick's intent (or respawn) and hand it to the arena. */
  think(arena: Arena): void {
    const sn = arena.snakeOf(this.player);
    if (!sn) {
      if (this.respawnAt === 0) this.respawnAt = arena.tickNo + 20 + this.rng.int(40);
      if (arena.tickNo >= this.respawnAt) {
        this.respawnAt = 0;
        arena.control(this.player, { t: 'respawn' });
      }
      return;
    }
    const hx = sn.motion.points[0] as number;
    const hy = sn.motion.points[1] as number;
    const lookAhead = 120 + 260 * this.skill;
    let angle: number;
    let boost = false;

    const danger = arena.dangerAhead(sn, lookAhead);
    const fromCentre = Math.hypot(hx, hy);
    if (fromCentre > arena.wall.radius - lookAhead * 1.4) {
      angle = Math.atan2(-hy, -hx); // head back in from the wall
    } else if (danger && this.rng.next() < 0.4 + 0.6 * this.skill) {
      angle = sn.motion.angle - danger.side * 1.2; // turn away from the body
    } else {
      const food = arena.foodNear(hx, hy, 300 + 500 * this.skill);
      if (food) {
        angle = Math.atan2(food.y - hy, food.x - hx);
        // Skilled bots sprint for gold when they can afford the length.
        boost = food.gold && sn.motion.mass > 160 && this.rng.next() < 0.3 * this.skill;
      } else {
        this.wander += this.rng.range(-0.3, 0.3);
        angle = this.wander;
      }
    }
    angle += this.rng.range(-1, 1) * (1 - this.skill) * 0.6; // clumsiness
    this.seq++;
    arena.input(this.player, { seq: this.seq, angle, boost });
  }
}

export function makeBots(count: number, skill: number, chance: Chance): Bot[] {
  return Array.from(
    { length: count },
    (_, i) => new Bot(i, skill, chance.stream(CHANCE_STREAMS.botNoise)),
  );
}
