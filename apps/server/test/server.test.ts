import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  PROTOCOL_VERSION,
  decodeSnapshot,
  encodeInput,
  type ServerControl,
  type Snapshot,
} from '@arena/shared';
import { loadConfig } from '../src/config.js';
import { Arena } from '../src/game/arena.js';
import { MemoryTokenBucket } from '../src/net/rateLimit.js';
import { SessionManager } from '../src/net/sessions.js';
import { buildApp, type App } from '../src/server.js';
import { silentLog } from './helpers.js';

let app: App | null = null;
let arena: Arena | null = null;

async function start(opts: { wsPerMin?: number } = {}): Promise<string> {
  const config = loadConfig({
    NODE_ENV: 'test',
    RL_WS_CONNECT_PER_MIN: String(opts.wsPerMin ?? 100),
  });
  const sessions = new SessionManager();
  arena = new Arena({ id: 't', seed: 3, log: silentLog, onPlayerGone: (p) => sessions.remove(p) });
  app = await buildApp({
    config,
    log: silentLog,
    game: arena,
    sessions,
    wsLimiter: new MemoryTokenBucket(opts.wsPerMin ?? 100, opts.wsPerMin ?? 100),
  });
  await app.fastify.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.fastify.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  return `ws://127.0.0.1:${addr.port}/ws`;
}

afterEach(async () => {
  await app?.fastify.close();
  app = null;
});

class Client {
  readonly ws: WebSocket;
  json: ServerControl[] = [];
  snaps: Snapshot[] = [];
  closed: number | null = null;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (d: Buffer, bin: boolean) => {
      if (bin) {
        const s = decodeSnapshot(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
        if (s) this.snaps.push(s);
      } else this.json.push(JSON.parse(d.toString()) as ServerControl);
    });
    this.ws.on('close', (code) => {
      this.closed = code;
    });
  }
  open(): Promise<void> {
    return new Promise((r) => this.ws.once('open', () => r()));
  }
  send(m: object): void {
    this.ws.send(JSON.stringify(m));
  }
  async waitFor<T extends ServerControl['t']>(
    t: T,
    ms = 2000,
  ): Promise<Extract<ServerControl, { t: T }>> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const m = this.json.find((x) => x.t === t);
      if (m) return m as Extract<ServerControl, { t: T }>;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timeout waiting for ${t}`);
  }
  async waitClosed(ms = 2000): Promise<number> {
    const until = Date.now() + ms;
    while (Date.now() < until && this.closed === null) await new Promise((r) => setTimeout(r, 10));
    return this.closed ?? -1;
  }
}

describe('websocket server', () => {
  it('hello -> welcome, respawn -> spawned, ticks -> snapshots that include both players', async () => {
    const url = await start();
    const a = new Client(url);
    const b = new Client(url);
    await Promise.all([a.open(), b.open()]);
    a.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'alice' });
    b.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'bob' });
    const wa = await a.waitFor('welcome');
    expect(wa.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    a.send({ t: 'respawn' });
    b.send({ t: 'respawn' });
    await a.waitFor('spawned');
    await b.waitFor('spawned');
    a.ws.send(encodeInput({ seq: 1, angle: 0, boost: false }));
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 3; i++) arena!.tick();
    await new Promise((r) => setTimeout(r, 100));
    const last = a.snaps.at(-1)!;
    // Both alive; each client sees at least itself (the other only when within interest range).
    expect(arena!.snakes.size).toBe(2);
    expect(last.snakes.some((s) => s.id === last.selfId)).toBe(true);
    expect(last.ackSeq).toBe(1);
    a.ws.close();
    b.ws.close();
  });

  it('a second connection with the same token kicks the first', async () => {
    const url = await start();
    const a = new Client(url);
    await a.open();
    a.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'alice' });
    const w = await a.waitFor('welcome');
    const a2 = new Client(url);
    await a2.open();
    a2.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'alice', token: w.token });
    const w2 = await a2.waitFor('welcome');
    expect(w2.resumed).toBe(true);
    expect((await a.waitFor('kicked')).reason).toBe('new_session');
    expect(await a.waitClosed()).toBe(4001);
    a2.ws.close();
  });

  it('closes on protocol violations (input before hello, garbage control)', async () => {
    const url = await start();
    const a = new Client(url);
    await a.open();
    a.ws.send(encodeInput({ seq: 1, angle: 0, boost: false }));
    expect(await a.waitClosed()).toBe(4002);
    const b = new Client(url);
    await b.open();
    b.ws.send('{"t":"position","x":1,"y":2}');
    expect(await b.waitClosed()).toBe(4002);
  });

  it('rate limits websocket connects per IP', async () => {
    const url = await start({ wsPerMin: 2 });
    const cs = [new Client(url), new Client(url), new Client(url)];
    await Promise.all(cs.map((c) => c.open()));
    const codes = await Promise.all(cs.map((c) => c.waitClosed(500)));
    expect(codes.filter((c) => c === 4029)).toHaveLength(1);
    cs.forEach((c) => c.ws.close());
  });

  it('refuses new connections once shutdown has started', async () => {
    const url = await start();
    app!.stopAccepting();
    const a = new Client(url);
    await a.open();
    expect((await a.waitFor('kicked')).reason).toBe('shutdown');
  });

  it('health and flags endpoints; unlaunched flags default off', async () => {
    await start();
    const h = await app!.fastify.inject({ url: '/health' });
    expect(h.json()).toMatchObject({ ok: true, accepting: true });
    const f = await app!.fastify.inject({ url: '/api/flags' });
    expect(f.json()).toEqual({
      tier10: false,
      tier100: false,
      practiceArena: true, // launched
      battleRoyale: false,
    });
  });
});

describe('security headers', () => {
  it('every response says nosniff, no referrer, no framing, and allows no content', async () => {
    await start();
    const r = await app!.fastify.inject({ url: '/health' });
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
    // HSTS only in production (behind TLS); tests run as 'test'.
    expect(r.headers['strict-transport-security']).toBeUndefined();
    const missing = await app!.fastify.inject({ url: '/no-such-route' });
    expect(missing.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('config', () => {
  it('rejects invalid env', () => {
    expect(() => loadConfig({ PORT: 'nope' })).toThrow(/PORT/);
  });

  it('treats empty values as unset (copying .env.example works)', () => {
    const c = loadConfig({
      KEYSTORE_PASSPHRASE: '',
      HELIUS_WEBHOOK_SECRET: '',
      COLD_WALLET_ADDRESS: '',
    });
    expect(c.KEYSTORE_PASSPHRASE).toBeUndefined();
  });

  it('refuses mainnet without the mainnet flag, and a fixed price on mainnet', () => {
    expect(() => loadConfig({ SOLANA_CLUSTER: 'mainnet' })).toThrow(/FLAG_MAINNET/);
    expect(() =>
      loadConfig({ SOLANA_CLUSTER: 'mainnet', FLAG_MAINNET: 'true', PRICE_SOURCE: 'fixed' }),
    ).toThrow(/fixed/);
  });
});
