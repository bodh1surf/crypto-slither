/**
 * Local development Postgres without Docker: a persistent embedded Postgres 17
 * in ./data/dev-pg on port 55432 (the same port docker-compose uses).
 *
 *   pnpm dev:db      (leave running; Ctrl+C to stop)
 */
import { existsSync, mkdirSync } from 'node:fs';
import EmbeddedPostgres from 'embedded-postgres';

const dir = './data/dev-pg';
const fresh = !existsSync(dir);
mkdirSync('./data', { recursive: true });
const pg = new EmbeddedPostgres({
  databaseDir: dir,
  user: 'arena',
  password: 'arena-dev-only',
  port: 55432,
  persistent: true,
});
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase('arena');
console.log('dev postgres ready: postgres://arena:arena-dev-only@127.0.0.1:55432/arena');
const stop = async (): Promise<void> => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
