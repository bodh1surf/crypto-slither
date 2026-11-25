/**
 * Phase 1 acceptance, runnable in CI: boots the server, runs two headless
 * clients with 50ms lag and 40ms jitter each way, and fails if p95 perceived
 * divergence is not under 100ms.
 */
import { spawn } from 'node:child_process';

const PORT = 18080;

async function waitHealthy(): Promise<void> {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not become healthy');
}

async function main(): Promise<void> {
  const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
    env: {
      ...process.env,
      PORT: String(PORT),
      GAME_PORT: String(PORT + 1),
      GAME_TRANSPORT: 'uws',
      LOG_LEVEL: 'warn',
      ARENA_SEED: '42',
      REPLAY_DIR: './data/ci-replays',
    },
    stdio: 'inherit',
  });
  try {
    await waitHealthy();
    const code = await new Promise<number>((resolve) => {
      const c = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          'tools/headless-clients.ts',
          '--clients',
          '2',
          '--lag',
          '50',
          '--jitter',
          '40',
          '--seconds',
          '20',
          '--url',
          `ws://127.0.0.1:${PORT + 1}/ws`,
        ],
        { stdio: 'inherit' },
      );
      c.on('exit', (x) => resolve(x ?? 1));
    });
    process.exitCode = code;
  } finally {
    server.kill('SIGTERM');
  }
}

void main();
