/**
 * In-process arena benchmark: N simulated players with random steering, no
 * network. Measures pure server tick cost (simulation + snapshot encoding).
 *
 *   pnpm exec tsx tools/bench-arena.ts --players 200 --ticks 600
 */
import { Rng, type ServerControl } from '@arena/shared';
import { Arena } from '../apps/server/src/game/arena.js';
import { createLogger } from '../apps/server/src/logger.js';
import { SessionManager, type Connection } from '../apps/server/src/net/sessions.js';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1] ?? '');
const N = Number(args.get('players') ?? 200);
const TICKS = Number(args.get('ticks') ?? 600);

let bytes = 0;
class NullConn implements Connection {
  readonly ip = '0.0.0.0';
  sendBinary(d: ArrayBuffer): void {
    bytes += d.byteLength;
  }
  sendJson(_m: ServerControl): void {}
  close(): void {}
}

const sessions = new SessionManager();
const arena = new Arena({ id: 'bench', seed: 1, log: createLogger('fatal', false) });
const rng = new Rng(2);
const players = Array.from({ length: N }, (_, i) => {
  const { player } = sessions.attach(new NullConn(), `b${i}`, undefined);
  arena.join(player, false);
  arena.spawn(player);
  return { player, seq: 0, wander: rng.range(-Math.PI, Math.PI) };
});

const times: number[] = [];
for (let t = 0; t < TICKS; t++) {
  for (const p of players) {
    const sn = [...arena.snakes.values()].find((s) => s.player === p.player);
    if (!sn) {
      if (rng.next() < 0.1) arena.control(p.player, { t: 'respawn' });
      continue;
    }
    const hx = sn.motion.points[0]!;
    const hy = sn.motion.points[1]!;
    p.wander += rng.range(-0.25, 0.25);
    if (Math.hypot(hx, hy) > arena.wall.radius * 0.6) p.wander = Math.atan2(-hy, -hx);
    arena.input(p.player, { seq: ++p.seq, angle: p.wander, boost: rng.next() < 0.05 });
  }
  const t0 = performance.now();
  arena.tick();
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const q = (p: number): string =>
  times[Math.min(times.length - 1, Math.floor(p * times.length))]!.toFixed(2);
console.log(
  JSON.stringify({
    ...arena.stats(),
    players: N,
    ticks: TICKS,
    tickMs: { p50: +q(0.5), p99: +q(0.99), max: +q(1) },
    kbPerSecPerPlayer: +(bytes / N / (TICKS / 20) / 1024).toFixed(1),
  }),
);
