/**
 * Public status: live health of each part of the service plus the incident
 * history, for the /status page. Honest by construction: every state comes from
 * a real check made at most 10 seconds ago, and incidents are written by a
 * person (`pnpm incident`), never generated to look good.
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from './db/db.js';
import type { PriceFeed } from './price/price.js';

type State = 'ok' | 'degraded' | 'down';

/** When each background loop last finished a pass. */
export class LoopHealth {
  private readonly last = new Map<string, number>();
  mark(name: string): void {
    this.last.set(name, Date.now());
  }
  ageMs(name: string): number | null {
    const t = this.last.get(name);
    return t === undefined ? null : Date.now() - t;
  }
}

export interface StatusDeps {
  db: Db;
  price: PriceFeed;
  loops: LoopHealth;
  startedAt: number;
}

interface Component {
  id: 'game' | 'database' | 'price' | 'deposits' | 'withdrawals';
  state: State;
  detail: Record<string, number>;
}

/** A loop that runs every few seconds is healthy if it finished recently (or the server just started). */
const loopState = (age: number | null, uptimeMs: number, limitMs: number): State =>
  age === null ? (uptimeMs < limitMs ? 'ok' : 'down') : age <= limitMs ? 'ok' : 'degraded';

export function registerStatusApi(app: FastifyInstance, d: StatusDeps): void {
  let cached: { at: number; body: unknown } | null = null;

  const build = async (): Promise<unknown> => {
    const uptimeMs = Date.now() - d.startedAt;
    const components: Component[] = [];

    const g = app.gameStats?.() ?? null;
    components.push({
      id: 'game',
      // The tick budget is 50 ms (20 Hz); above 40 ms players start to feel it.
      state: g === null ? 'down' : (g['tickMs'] ?? 0) > 40 ? 'degraded' : 'ok',
      detail: g ? { players: g['players'] ?? 0, tickMs: g['tickMs'] ?? 0 } : {},
    });

    let dbOk = true;
    const t0 = performance.now();
    let queued = 0;
    let oldestMinutes = 0;
    let incidents: unknown[] = [];
    try {
      const w = await d.db.query<{ n: number; oldest: number | null }>(
        `SELECT count(*)::INT AS n,
                EXTRACT(EPOCH FROM now() - min(created_at))::INT AS oldest
           FROM chain_transfers
          WHERE kind = 'withdrawal' AND status IN ('pending', 'signed', 'broadcast', 'confirmed')`,
      );
      queued = w.rows[0]?.n ?? 0;
      oldestMinutes = Math.floor((w.rows[0]?.oldest ?? 0) / 60);
      const r = await d.db.query<{
        id: bigint;
        title: string;
        body: string;
        severity: string;
        started_at: Date;
        resolved_at: Date | null;
        resolution: string | null;
      }>(
        `SELECT id, title, body, severity, started_at, resolved_at, resolution FROM status_incidents
          WHERE resolved_at IS NULL OR started_at > now() - interval '30 days'
          ORDER BY started_at DESC LIMIT 20`,
      );
      incidents = r.rows.map((x) => ({
        id: x.id.toString(),
        title: x.title,
        body: x.body,
        severity: x.severity,
        startedAt: x.started_at.toISOString(),
        resolvedAt: x.resolved_at?.toISOString() ?? null,
        resolution: x.resolution,
      }));
    } catch {
      dbOk = false;
    }
    const ms = Math.round(performance.now() - t0);
    components.push({
      id: 'database',
      state: !dbOk ? 'down' : ms > 500 ? 'degraded' : 'ok',
      detail: { ms },
    });
    // Without a fresh price, cash-outs and withdrawals pause rather than use an old rate.
    components.push({ id: 'price', state: d.price.fresh() ? 'ok' : 'degraded', detail: {} });
    components.push({
      id: 'deposits',
      state: dbOk ? loopState(d.loops.ageMs('deposits'), uptimeMs, 30_000) : 'down',
      detail: {},
    });
    const outbox = loopState(d.loops.ageMs('outbox'), uptimeMs, 60_000);
    components.push({
      id: 'withdrawals',
      state: !dbOk ? 'down' : outbox !== 'ok' ? outbox : oldestMinutes > 15 ? 'degraded' : 'ok',
      detail: { queued, oldestMinutes },
    });

    return {
      generatedAt: new Date().toISOString(),
      uptimeSeconds: Math.floor(uptimeMs / 1000),
      components,
      incidents,
    };
  };

  app.get('/api/status/summary', async () => {
    if (cached && Date.now() - cached.at < 10_000) return cached.body;
    cached = { at: Date.now(), body: await build() };
    return cached.body;
  });
}
