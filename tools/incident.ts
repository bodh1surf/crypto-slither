/**
 * Post and resolve incidents on the public status page (/status).
 *
 *   pnpm incident list
 *   pnpm incident open "<title>" "<what players see>" [minor|major|maintenance]
 *   pnpm incident update <id> "<latest details>"
 *   pnpm incident resolve <id> "<what fixed it>"
 *
 * Uses DATABASE_URL from the environment, else from apps/server/.env.
 * Write for players: what is affected, whether money is safe, what to expect.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createDb } from '../apps/server/src/db/db.js';

function databaseUrl(): string {
  if (process.env['DATABASE_URL']) return process.env['DATABASE_URL'];
  const file = 'apps/server/.env';
  if (!existsSync(file)) return '';
  // Node's own parser, the one the server's --env-file uses (quotes, # comments).
  return (parseEnv(readFileSync(file, 'utf8')) as Record<string, string>)['DATABASE_URL'] ?? '';
}

const url = databaseUrl();
if (!url) {
  console.error('DATABASE_URL is not set (environment or apps/server/.env).');
  process.exit(1);
}
const [cmd, a, b, c] = process.argv.slice(2);
const db = createDb(url);
const usage = (): never => {
  console.error(
    'usage:\n  pnpm incident list\n  pnpm incident open "<title>" "<details>" [minor|major|maintenance]\n' +
      '  pnpm incident update <id> "<details>"\n  pnpm incident resolve <id> "<what fixed it>"',
  );
  process.exit(1);
};

try {
  if (cmd === 'list') {
    const r = await db.query<{
      id: bigint;
      title: string;
      severity: string;
      started_at: Date;
      resolved_at: Date | null;
    }>(
      'SELECT id, title, severity, started_at, resolved_at FROM status_incidents ORDER BY started_at DESC LIMIT 20',
    );
    if (r.rows.length === 0) console.log('No incidents.');
    for (const x of r.rows)
      console.log(
        `#${x.id.toString()} [${x.severity}] ${x.title} · ${x.started_at.toISOString()} · ${x.resolved_at ? 'resolved' : 'OPEN'}`,
      );
  } else if (cmd === 'open') {
    if (!a) usage();
    const severity = c ?? 'minor';
    if (!['minor', 'major', 'maintenance'].includes(severity)) usage();
    const r = await db.query<{ id: bigint }>(
      'INSERT INTO status_incidents (title, body, severity) VALUES ($1, $2, $3) RETURNING id',
      [a, b ?? '', severity],
    );
    console.log(`opened incident #${(r.rows[0] as { id: bigint }).id.toString()}`);
  } else if (cmd === 'update' || cmd === 'resolve') {
    if (!a || !/^\d+$/.test(a) || !b) usage();
    const r =
      cmd === 'update'
        ? await db.query('UPDATE status_incidents SET body = $2 WHERE id = $1', [a, b])
        : await db.query(
            'UPDATE status_incidents SET resolved_at = now(), resolution = $2 WHERE id = $1 AND resolved_at IS NULL',
            [a, b],
          );
    console.log(r.rowCount ? `${cmd}d incident #${a}` : `no open incident #${a}`);
  } else {
    usage();
  }
} finally {
  await db.end();
}
