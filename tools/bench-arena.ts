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
  sendBinary(d: Uint8Array): void {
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
const byPlayer = new Map<unknown, typeof arena.snakes extends Map<number, infer S> ? S : never>();
for (let t = 0; t < TICKS; t++) {
  for (const p of players) {
    const sn = byPlayer.get(p.player);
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
  byPlayer.clear();
  for (const s of arena.snakes.values()) byPlayer.set(s.player, s);
  const t0 = performance.now();
  arena.tick();
  times.push(performance.now() - t0);
}
if (args.has('trace')) {
  // Per-100-tick windows: shows whether spikes are start-up or steady state.
  for (let w = 0; w < times.length; w += 100) {
    const win = times.slice(w, w + 100).sort((a, b) => a - b);
    console.log(
      `ticks ${w}-${w + 99}: p50 ${win[50]?.toFixed(1)} p99 ${win[98]?.toFixed(1)} max ${win.at(-1)?.toFixed(1)}`,
    );
  }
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
