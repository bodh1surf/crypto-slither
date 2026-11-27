/**
 * Phase 6 load test: a bot army against a real server process.
 *
 *   pnpm bot-army --bots 1000 --minutes 10 [--workers 4] [--url ws://...]
 *
 * Without --url it starts its own server (guest/play-value arena, connect
 * rate limit raised for the test) and reads the server's tick histogram from
 * its log. Bots run in worker processes so they do not steal the server's CPU
 * on the same machine. Each bot steers, boosts, respawns on death and runs
 * client prediction on its own snake.
 *
 * Pass criteria (spec): p99 server tick < 50 ms over the run, no dropped
 * sessions (every bot connected for the whole run, no unexpected closes).
 */
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import {
  BodyTracker,
  PROTOCOL_VERSION,
  Rng,
  SPEED_PER_TICK,
  TICK_MS,
  decodeHeaderAndSnake,
  encodeInput,
  type ServerControl,
} from '@arena/shared';
import { Predictor } from '../apps/client/src/predict.js';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1] ?? '');

interface WorkerReport {
  t: 'report';
  connected: number;
  opened: number;
  unexpectedCloses: number;
  connectFailures: number;
  snapshots: number;
  deaths: number;
  divergence: number[];
  errors: string[];
}

// ------------------------------------------------------------------ worker
async function runWorker(): Promise<void> {
  const url = process.env['BOT_URL'] as string;
  const n = Number(process.env['BOT_COUNT']);
  const first = Number(process.env['BOT_FIRST']);
  const rampMs = Number(process.env['BOT_RAMP_MS'] ?? '10');
  let opened = 0;
  let connected = 0;
  let unexpectedCloses = 0;
  let connectFailures = 0;
  let snapshots = 0;
  let deaths = 0;
  let divergence: number[] = [];
  let stopping = false;
  const errorSamples: string[] = [];
  const sockets: WebSocket[] = [];

  const startBot = (idx: number): void => {
    const rng = new Rng(7000 + idx);
    const pred = new Predictor();
    const tracker = new BodyTracker();
    const ws = new WebSocket(url, { perMessageDeflate: false });
    ws.binaryType = 'nodebuffer';
    sockets.push(ws);
    let selfId = 0;
    let seq = 0;
    let wall = 1400;
    let wander = rng.range(-Math.PI, Math.PI);
    let timer: NodeJS.Timeout | null = null;
    let wasOpen = false;
    ws.on('open', () => {
      wasOpen = true;
      opened++;
      connected++;
      ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: `bot${idx}` }));
      ws.send(JSON.stringify({ t: 'respawn' }));
      timer = setInterval(() => {
        if (selfId === 0 || !pred.state) return;
        const hx = pred.state.points[0] as number;
        const hy = pred.state.points[1] as number;
        wander += rng.range(-0.25, 0.25);
        let angle = wander;
        if (Math.hypot(hx, hy) > wall * 0.6) {
          angle = Math.atan2(-hy, -hx);
          wander = angle;
        }
        seq++;
        const intent = { seq, angle, boost: rng.next() < 0.05 };
        ws.send(encodeInput(intent));
        pred.step(intent);
      }, TICK_MS);
    });
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) {
        const m = JSON.parse(data.toString()) as ServerControl;
        if (m.t === 'spawned') {
          selfId = m.snakeId;
          pred.reset();
          tracker.clear();
        } else if (m.t === 'died') {
          deaths++;
          selfId = 0;
          pred.reset();
          setTimeout(
            () => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ t: 'respawn' })),
            300,
          );
        }
        return;
      }
      snapshots++;
      const d = decodeHeaderAndSnake(
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        selfId,
      );
      if (!d) return;
      wall = d.header.wallRadius;
      if (d.snake && d.header.selfId === selfId) {
        const [own] = tracker.apply([d.snake]);
        if (own) {
          const div = pred.reconcile(own, d.header.ackSeq);
          if (div >= 0 && divergence.length < 20000) divergence.push(div);
        }
      }
    });
    ws.on('close', (code: number) => {
      if (timer) clearInterval(timer);
      if (!wasOpen) return; // counted as a connect failure
      connected--;
      if (!stopping) {
        unexpectedCloses++;
        if (errorSamples.length < 5) errorSamples.push(`close ${code}`);
      }
    });
    ws.on('error', (err: Error) => {
      if (!wasOpen && !stopping) {
        connectFailures++;
        if (errorSamples.length < 5) errorSamples.push(err.message);
      }
    });
  };

  for (let i = 0; i < n; i++) {
    startBot(first + i);
    await new Promise((r) => setTimeout(r, rampMs));
  }
  const report = (): void => {
    const r: WorkerReport = {
      t: 'report',
      connected,
      opened,
      unexpectedCloses,
      connectFailures,
      snapshots,
      deaths,
      divergence,
      errors: errorSamples,
    };
    process.send?.(r);
    snapshots = 0;
    divergence = [];
  };
  const reportTimer = setInterval(report, 5000);
  process.on('message', (m: { t: string }) => {
    if (m.t === 'stop') {
      stopping = true;
      clearInterval(reportTimer);
      report();
      for (const s of sockets) s.close();
      setTimeout(() => process.exit(0), 500);
    }
  });
}

// --------------------------------------------------------------- coordinator
interface TickHist {
  ticks: number;
  p50: number;
  p99: number;
  max: number;
  dropped: number;
}

async function runCoordinator(): Promise<void> {
  const bots = Number(args.get('bots') ?? 1000);
  const minutes = Number(args.get('minutes') ?? 10);
  const workers = Number(args.get('workers') ?? 4);
  const port = Number(args.get('port') ?? 18090);
  let url = args.get('url');
  let server: ChildProcess | null = null;
  const tickWindows: TickHist[] = [];
  const startedAt = Date.now();

  if (!url) {
    url = `ws://127.0.0.1:${port + 1}/ws`; // uWebSockets.js game port
    server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
      env: {
        ...process.env,
        PORT: String(port),
        GAME_PORT: String(port + 1),
        GAME_TRANSPORT: 'uws',
        LOG_LEVEL: 'info',
        ARENA_SEED: '424242',
        REPLAY_DIR: './data/loadtest-replays',
        RL_WS_CONNECT_PER_MIN: '1000000',
        DATABASE_URL: '',
        NODE_ENV: 'development',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let buf = '';
    server.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString();
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.includes('"tick stats"')) continue;
        try {
          const j = JSON.parse(line) as { tickHist: TickHist; alive: number; avgVisible: number };
          if (j.tickHist.ticks > 0) tickWindows.push(j.tickHist);
        } catch {
          // ignore
        }
      }
    });
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break;
      } catch {
        // starting
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  const per = Math.ceil(bots / workers);
  const children: ChildProcess[] = [];
  const latest = new Map<ChildProcess, WorkerReport>();
  const totals = { unexpectedCloses: 0, connectFailures: 0, deaths: 0 };
  let divergenceAll: number[] = [];
  for (let w = 0; w < workers; w++) {
    const count = Math.min(per, bots - w * per);
    if (count <= 0) break;
    const c = fork(fileURLToPath(import.meta.url), ['--worker', '1'], {
      execArgv: ['--import', 'tsx'],
      env: {
        ...process.env,
        BOT_URL: url,
        BOT_COUNT: String(count),
        BOT_FIRST: String(w * per),
        BOT_RAMP_MS: String(args.get('ramp') ?? '10'),
      },
    });
    c.on('message', (r: WorkerReport) => {
      latest.set(c, r);
      divergenceAll.push(...r.divergence);
      if (divergenceAll.length > 200_000) divergenceAll = divergenceAll.slice(-100_000);
    });
    children.push(c);
  }

  const status = setInterval(() => {
    const rs = [...latest.values()];
    const connected = rs.reduce((a, r) => a + r.connected, 0);
    const snaps = rs.reduce((a, r) => a + r.snapshots, 0);
    const lastTick = tickWindows.at(-1);
    console.log(
      `[${((Date.now() - startedAt) / 1000).toFixed(0)}s] connected ${connected}/${bots} · snapshots/s/bot ${(snaps / 5 / Math.max(1, connected)).toFixed(1)}` +
        ` · unexpected closes ${rs.reduce((a, r) => a + r.unexpectedCloses, 0)}` +
        (lastTick
          ? ` · server tick p50 ${lastTick.p50.toFixed(1)} p99 ${lastTick.p99.toFixed(1)} max ${lastTick.max.toFixed(1)} ms, dropped ${lastTick.dropped}`
          : ''),
    );
  }, 10_000);

  await new Promise((r) => setTimeout(r, minutes * 60_000));
  clearInterval(status);
  await Promise.all(
    children.map(
      (c) =>
        new Promise<void>((resolve) => {
          c.once('exit', () => resolve());
          c.send({ t: 'stop' });
        }),
    ),
  );
  for (const r of latest.values()) {
    totals.unexpectedCloses += r.unexpectedCloses;
    totals.connectFailures += r.connectFailures;
    totals.deaths += r.deaths;
  }
  const opened = [...latest.values()].reduce((a, r) => a + r.opened, 0);
  const errors = [...new Set([...latest.values()].flatMap((r) => r.errors))].slice(0, 8);
  if (errors.length) console.log('sample errors:', errors);
  server?.kill('SIGTERM');

  // Skip the first 30 s (ramp-up: every bot connecting and spawning).
  const steady = tickWindows.slice(3);
  const p99 = steady.length ? Math.max(...steady.map((w) => w.p99)) : NaN;
  const p50 = steady.length
    ? (steady.map((w) => w.p50).sort((a, b) => a - b)[Math.floor(steady.length / 2)] ?? NaN)
    : NaN;
  const dropped = steady.reduce((a, w) => a + w.dropped, 0);
  divergenceAll.sort((a, b) => a - b);
  const pct = (q: number): number =>
    divergenceAll[Math.min(divergenceAll.length - 1, Math.floor(q * divergenceAll.length))] ?? 0;
  const pxPerMs = SPEED_PER_TICK / TICK_MS;
  const result = {
    bots,
    minutes,
    opened,
    unexpectedCloses: totals.unexpectedCloses,
    connectFailures: totals.connectFailures,
    deaths: totals.deaths,
    serverTickMs: {
      worstWindowP99: +p99.toFixed(2),
      medianWindowP50: +p50.toFixed(2),
      droppedTicks: dropped,
      windows: steady.length,
    },
    divergenceMs: {
      p50: +(pct(0.5) / pxPerMs).toFixed(1),
      p95: +(pct(0.95) / pxPerMs).toFixed(1),
      p99: +(pct(0.99) / pxPerMs).toFixed(1),
    },
  };
  console.log(JSON.stringify(result, null, 2));
  const pass =
    p99 < 50 &&
    totals.unexpectedCloses === 0 &&
    totals.connectFailures === 0 &&
    opened === bots &&
    dropped === 0;
  console.log(pass ? 'PASS: p99 tick < 50 ms, no dropped sessions' : 'FAIL');
  process.exit(pass ? 0 : 1);
}

if (args.has('worker')) void runWorker();
else void runCoordinator();
