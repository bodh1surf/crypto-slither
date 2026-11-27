/**
 * Run the game server with the CPU profiler on, write the profile after
 * PROFILE_MS, then exit. (Windows cannot deliver SIGINT to a child, and Node
 * only writes --cpu-prof output on a clean exit.)
 *
 *   PORT=18091 PROFILE_MS=45000 pnpm exec tsx tools/profile-server.ts
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { Session } from 'node:inspector/promises';

const session = new Session();
session.connect();
await session.post('Profiler.enable');
await session.post('Profiler.setSamplingInterval', { interval: 200 });
await session.post('Profiler.start');
await import('../apps/server/src/index.js');
setTimeout(
  () => {
    void (async () => {
      const { profile } = await session.post('Profiler.stop');
      mkdirSync('data/prof', { recursive: true });
      writeFileSync('data/prof/server.cpuprofile', JSON.stringify(profile));
      console.error('profile written');
      process.exit(0);
    })();
  },
  Number(process.env['PROFILE_MS'] ?? 45000),
);
