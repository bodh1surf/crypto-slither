import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, decodeSnapshot, encodeInput, type ServerControl } from '@arena/shared';
import { Arena } from '../src/game/arena.js';
import { MemoryTokenBucket } from '../src/net/rateLimit.js';
import { SessionManager } from '../src/net/sessions.js';
import { startUwsTransport, type UwsTransport } from '../src/net/uwsTransport.js';
import { silentLog } from './helpers.js';

let transport: UwsTransport | null = null;
let accepting = true;

async function start(opts: { perMin?: number; origins?: string[] } = {}) {
  const sessions = new SessionManager();
  const arena = new Arena({
    id: 'u',
    seed: 2,
    log: silentLog,
    onPlayerGone: (p) => sessions.remove(p),
  });
  accepting = true;
  transport = await startUwsTransport(
    {
      log: silentLog,
      game: arena,
      sessions,
      wsLimiter: new MemoryTokenBucket(opts.perMin ?? 100, opts.perMin ?? 100),
      isAccepting: () => accepting,
      origins: opts.origins ?? [],
    },
    { host: '127.0.0.1', port: 0, trustProxy: false, log: silentLog },
  );
  return { arena, url: `ws://127.0.0.1:${transport.port}/ws` };
}

afterEach(() => {
  transport?.close();
  transport = null;
});

function client(url: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(url, { headers });
  const json: ServerControl[] = [];
  let snaps = 0;
  let lastSnapTick = 0;
  let closed: number | null = null;
  ws.on('message', (d: Buffer, bin: boolean) => {
    if (bin) {
      snaps++;
      lastSnapTick =
        decodeSnapshot(new Uint8Array(d.buffer, d.byteOffset, d.byteLength))?.tick ?? 0;
    } else json.push(JSON.parse(d.toString()) as ServerControl);
  });
  ws.on('close', (c) => {
    closed = c;
  });
  ws.on('error', () => {});
  const opened = new Promise<void>((r) => ws.once('open', () => r()));
  const until = async (fn: () => boolean, ms = 2000): Promise<void> => {
    const end = Date.now() + ms;
    while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  };
  return {
    ws,
    json,
    opened,
    until,
    get snaps() {
      return snaps;
    },
    get lastSnapTick() {
      return lastSnapTick;
    },
    get closed() {
      return closed;
    },
    find<T extends ServerControl['t']>(t: T) {
      return json.find((m) => m.t === t) as Extract<ServerControl, { t: T }> | undefined;
    },
  };
}

describe('uWebSockets.js game transport', () => {
  it('runs the same protocol: hello, spawn, inputs and snapshots', async () => {
    const { arena, url } = await start();
    const c = client(url);
    await c.opened;
    c.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: 'u' }));
    await c.until(() => c.find('welcome') !== undefined);
    c.ws.send(JSON.stringify({ t: 'respawn' }));
    await c.until(() => c.find('spawned') !== undefined);
    c.ws.send(encodeInput({ seq: 1, angle: 0, boost: false }));
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 5; i++) arena.tick();
    await c.until(() => c.snaps >= 5);
    expect(c.lastSnapTick).toBe(arena.tickNo);
    c.ws.close();
  });

  it('kicks the older connection for the same account', async () => {
    const { url } = await start();
    const a = client(url);
    await a.opened;
    a.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: 'a' }));
    await a.until(() => a.find('welcome') !== undefined);
    const b = client(url);
    await b.opened;
    b.ws.send(
      JSON.stringify({
        t: 'hello',
        v: PROTOCOL_VERSION,
        name: 'a',
        token: a.find('welcome')?.token as string,
      }),
    );
    await a.until(() => a.closed !== null);
    expect(a.find('kicked')?.reason).toBe('new_session');
    expect(a.closed).toBe(4001);
    b.ws.close();
  });

  it('closes on protocol violations and enforces origin and connect limits', async () => {
    // The rejected-origin socket never reaches the connect limiter, so one token covers `ok`.
    const { url } = await start({ perMin: 1, origins: ['https://good.example'] });
    const bad = client(url, { origin: 'https://evil.example' });
    await bad.until(() => bad.closed !== null);
    expect(bad.closed).toBe(4003);
    const ok = client(url, { origin: 'https://good.example' });
    await ok.opened;
    ok.ws.send(encodeInput({ seq: 1, angle: 0, boost: false })); // input before hello
    await ok.until(() => ok.closed !== null);
    expect(ok.closed).toBe(4002);
    const limited = client(url, { origin: 'https://good.example' });
    await limited.until(() => limited.closed !== null);
    expect(limited.closed).toBe(4029);
  });

  it('refuses new connections once shutdown has started', async () => {
    const { url } = await start();
    accepting = false;
    const c = client(url);
    await c.until(() => c.closed !== null);
    expect(c.find('kicked')?.reason).toBe('shutdown');
  });
});
