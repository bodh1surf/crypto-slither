/**
 * Headless WebSocket clients for acceptance and load checks.
 *
 *   pnpm exec tsx tools/headless-clients.ts --clients 2 --lag 50 --seconds 60
 *
 * Each client runs the real client Predictor (same shared stepSnake as the
 * server), steers a wandering path that avoids the wall, respawns on death,
 * and records the divergence between its prediction and the server.
 * Prints p50/p95/max divergence in px and in ms of travel, plus whether every
 * client could see the others.
 */
import WebSocket from 'ws';
import {
  PROTOCOL_VERSION,
  SPEED_PER_TICK,
  TICK_MS,
  Rng,
  BodyTracker,
  decodeSnapshot,
  encodeInput,
  type ServerControl,
  type Snapshot,
} from '@arena/shared';
import { Predictor } from '../apps/client/src/predict.js';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1] ?? '');
const N = Number(args.get('clients') ?? 2);
const LAG = Number(args.get('lag') ?? 0);
const SECONDS = Number(args.get('seconds') ?? 30);
const URL = args.get('url') ?? 'ws://127.0.0.1:8080/ws';
const QUIET = args.has('quiet');
const RAMP_MS = Number(args.get('ramp') ?? 20);
/** Extra random delay per message, order preserved (TCP never reorders). */
const JITTER = Number(args.get('jitter') ?? 0);

interface Stats {
  divergence: number[];
  deaths: number;
  snapshots: number;
  sawOthers: number;
  disconnects: number;
  bytes: number;
}

const allStats: Stats[] = [];

function runClient(idx: number): Promise<void> {
  return new Promise((resolve) => {
    const st: Stats = {
      divergence: [],
      deaths: 0,
      snapshots: 0,
      sawOthers: 0,
      disconnects: 0,
      bytes: 0,
    };
    allStats.push(st);
    const rng = new Rng(1000 + idx);
    const pred = new Predictor();
    const tracker = new BodyTracker();
    const ws = new WebSocket(URL);
    ws.binaryType = 'arraybuffer';
    let selfId = 0;
    let seq = 0;
    let wander = rng.range(-Math.PI, Math.PI);
    let lastSnap: Snapshot | null = null;
    const jr = new Rng(5000 + idx);
    const mkLater = (): ((fn: () => void) => void) => {
      let lastAt = 0;
      return (fn) => {
        if (LAG <= 0 && JITTER <= 0) return fn();
        const at = Math.max(lastAt, Date.now() + LAG + jr.next() * JITTER);
        lastAt = at;
        setTimeout(fn, at - Date.now());
      };
    };
    const laterOut = mkLater();
    const later = mkLater();
    const send = (d: string | ArrayBuffer): void =>
      laterOut(() => ws.readyState === ws.OPEN && ws.send(d));

    ws.on('open', () => {
      send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: `bot${idx}` }));
      send(JSON.stringify({ t: 'respawn' }));
    });
    ws.on('message', (data: ArrayBuffer | Buffer, isBinary: boolean) => {
      later(() => {
        if (!isBinary) {
          const m = JSON.parse(data.toString()) as ServerControl;
          if (m.t === 'spawned') {
            selfId = m.snakeId;
            pred.reset();
          } else if (m.t === 'died') {
            st.deaths++;
            selfId = 0;
            pred.reset();
            setTimeout(() => send(JSON.stringify({ t: 'respawn' })), 500);
          }
          return;
        }
        const buf =
          data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        st.bytes += buf.byteLength;
        const s = decodeSnapshot(buf);
        if (!s) return;
        lastSnap = s;
        st.snapshots++;
        if (s.snakes.length >= Math.min(N, 2)) st.sawOthers++;
        if (s.selfId !== 0) {
          selfId = s.selfId;
          const own = tracker.apply(s.snakes).find((x) => x.id === s.selfId);
          if (own) {
            const d = pred.reconcile(own, s.ackSeq);
            if (d >= 0) st.divergence.push(d);
          }
        }
      });
    });
    ws.on('close', () => {
      st.disconnects++;
      clearInterval(timer);
      resolve();
    });
    ws.on('error', () => {});

    const timer = setInterval(() => {
      if (selfId === 0 || !pred.state) return;
      const hx = pred.state.points[0]!;
      const hy = pred.state.points[1]!;
      const wall = lastSnap?.wallRadius ?? 1400;
      wander += rng.range(-0.25, 0.25);
      let angle = wander;
      if (Math.hypot(hx, hy) > wall * 0.6) {
        angle = Math.atan2(-hy, -hx); // head back toward the centre
        wander = angle;
      }
      seq++;
      const intent = { seq, angle, boost: rng.next() < 0.05 };
      send(encodeInput(intent));
      pred.step(intent);
    }, TICK_MS);

    setTimeout(() => ws.close(), SECONDS * 1000);
  });
}

function pct(a: number[], p: number): number {
  if (a.length === 0) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
}

async function main(): Promise<void> {
  const runs: Promise<void>[] = [];
  for (let i = 0; i < N; i++) {
    runs.push(runClient(i));
    if (RAMP_MS > 0) await new Promise((r) => setTimeout(r, RAMP_MS));
  }
  await Promise.all(runs);
  const div = allStats.flatMap((s) => s.divergence);
  const pxPerMs = SPEED_PER_TICK / TICK_MS;
  const report = {
    clients: N,
    lagMsEachWay: LAG,
    jitterMs: JITTER,
    seconds: SECONDS,
    samples: div.length,
    divergencePx: {
      p50: +pct(div, 0.5).toFixed(2),
      p95: +pct(div, 0.95).toFixed(2),
      max: +pct(div, 1).toFixed(2),
    },
    divergenceMs: {
      p50: +(pct(div, 0.5) / pxPerMs).toFixed(1),
      p95: +(pct(div, 0.95) / pxPerMs).toFixed(1),
      max: +(pct(div, 1) / pxPerMs).toFixed(1),
    },
    snapshotsPerClient: Math.round(allStats.reduce((a, s) => a + s.snapshots, 0) / N),
    sawOthersRatio: +(
      allStats.reduce((a, s) => a + s.sawOthers, 0) /
      Math.max(
        1,
        allStats.reduce((a, s) => a + s.snapshots, 0),
      )
    ).toFixed(3),
    deaths: allStats.reduce((a, s) => a + s.deaths, 0),
    kbPerSecPerClient: +(allStats.reduce((a, s) => a + s.bytes, 0) / N / SECONDS / 1024).toFixed(1),
  };
  const pass = report.divergenceMs.p95 < 100;
  if (!QUIET || !pass) console.log(JSON.stringify(report, null, 2));
  console.log(
    pass ? 'PASS: p95 perceived divergence < 100ms' : 'FAIL: p95 perceived divergence >= 100ms',
  );
  process.exit(pass ? 0 : 1);
}

void main();
