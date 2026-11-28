import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBank, type Bank } from '../src/bank.js';
import { loadConfig } from '../src/config.js';
import { Arena } from '../src/game/arena.js';
import { SessionManager } from '../src/net/sessions.js';
import { buildApp, type App } from '../src/server.js';
import { DerivedKeyStore } from '../src/solana/keystore.js';
import { freshDb } from './db-helpers.js';
import { FakeChain } from './fake-chain.js';
import { FakeConn, silentLog } from './helpers.js';

const TERMS_DIR = join(import.meta.dirname, '..', 'terms');
let drop: () => Promise<void>;
let bank: Bank;
let app: App;
const sessions = new SessionManager();

beforeAll(async () => {
  const f = await freshDb();
  drop = f.drop;
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: f.url,
    TERMS_DIR,
    PRICE_SOURCE: 'fixed',
    RL_AUTH_PER_MIN: '1000',
  });
  bank = await startBank(config, silentLog, {
    chain: new FakeChain(),
    keystore: new DerivedKeyStore(randomBytes(32)),
  });
  app = await buildApp({
    config,
    log: silentLog,
    game: new Arena({ id: 't', seed: 1, log: silentLog }),
    sessions,
    resolveAccount: bank.resolveAccount,
    registerRoutes: bank.registerRoutes,
  });
});
afterAll(async () => {
  await app.fastify.close();
  await bank.stop();
  await drop();
});

async function signup(
  displayName: string,
): Promise<{ status: number; cookie: string; error: string | undefined }> {
  const terms = (await app.fastify.inject({ url: '/api/terms' })).json() as {
    version: number;
    hash: string;
  };
  const r = await app.fastify.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: {
      email: `${displayName.toLowerCase()}-${randomBytes(3).toString('hex')}@t.test`,
      password: 'a long password',
      displayName,
      ageConfirmed: true,
      termsAccepted: true,
      termsVersion: terms.version,
      termsHash: terms.hash,
    },
  });
  const raw = r.headers['set-cookie'];
  const first = (Array.isArray(raw) ? raw[0] : raw) ?? '';
  return {
    status: r.statusCode,
    cookie: first.split(';')[0] ?? '',
    error: r.statusCode === 200 ? undefined : (r.json() as { error: string }).error,
  };
}
const call = (cookie: string, url: string, payload?: Record<string, unknown>) =>
  payload === undefined
    ? app.fastify.inject({ method: 'GET', url, headers: { cookie } })
    : app.fastify.inject({ method: 'POST', url, headers: { cookie }, payload });

describe('unique display names', () => {
  it('refuses a name already in use (ignoring case), at signup and on rename', async () => {
    expect((await signup('Mamba')).status).toBe(200);
    expect(await signup('mAMBA')).toMatchObject({ status: 400, error: 'name_taken' });
    const other = await signup('Cobra');
    const rename = await call(other.cookie, '/api/me/name', { displayName: 'MAMBA' });
    expect(rename.statusCode).toBe(400);
    expect(rename.json().error).toBe('name_taken');
    // Changing only the case of your own name is fine.
    expect((await call(other.cookie, '/api/me/name', { displayName: 'COBRA' })).statusCode).toBe(
      200,
    );
  });
});

describe('public profiles', () => {
  it('show stats for visible players and nothing for hidden ones', async () => {
    const a = await signup('Profiled');
    const p = await app.fastify.inject({ url: '/api/players/profiled' });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({
      name: 'Profiled',
      level: 1,
      gamesPlayed: 0,
      winningsCents: '0',
    });
    await call(a.cookie, '/api/me/settings', { showOnLeaderboard: false });
    expect((await app.fastify.inject({ url: '/api/players/Profiled' })).statusCode).toBe(404);
    expect((await app.fastify.inject({ url: '/api/players/nobody-here' })).statusCode).toBe(404);
  });
});

describe('friends', () => {
  it('request, accept, list with online status, and remove', async () => {
    const a = await signup('Alpha');
    const b = await signup('Bravo');
    expect((await call(a.cookie, '/api/friends/request', { name: 'bravo' })).json()).toEqual({
      result: 'requested',
    });
    expect((await call(a.cookie, '/api/friends/request', { name: 'Bravo' })).json().error).toBe(
      'already_requested',
    );
    expect((await call(a.cookie, '/api/friends/request', { name: 'Alpha' })).json().error).toBe(
      'self',
    );
    expect((await call(a.cookie, '/api/friends/request', { name: 'Ghost' })).json().error).toBe(
      'not_found',
    );
    expect((await call(b.cookie, '/api/friends')).json()).toEqual({
      friends: [],
      incoming: ['Alpha'],
      outgoing: [],
    });
    expect((await call(b.cookie, '/api/friends/accept', { name: 'Alpha' })).statusCode).toBe(200);

    // Bravo comes online in the game: Alpha sees the dot.
    const me = (await call(b.cookie, '/api/me')).json() as { accountId: string };
    sessions.attach(new FakeConn(), 'Bravo', undefined, `acct:${me.accountId}`);
    expect((await call(a.cookie, '/api/friends')).json()).toEqual({
      friends: [{ name: 'Bravo', online: true }],
      incoming: [],
      outgoing: [],
    });

    expect((await call(b.cookie, '/api/friends/remove', { name: 'Alpha' })).statusCode).toBe(200);
    expect((await call(a.cookie, '/api/friends')).json().friends).toEqual([]);
  });

  it('a request back to someone who already asked you accepts it', async () => {
    const c = await signup('Charlie');
    const d = await signup('Delta');
    await call(c.cookie, '/api/friends/request', { name: 'Delta' });
    expect((await call(d.cookie, '/api/friends/request', { name: 'Charlie' })).json()).toEqual({
      result: 'accepted',
    });
    expect((await call(c.cookie, '/api/friends')).json().friends).toEqual([
      { name: 'Delta', online: false },
    ]);
  });
});

describe('direct messages', () => {
  async function friends(a: string, b: string) {
    const x = await signup(a);
    const y = await signup(b);
    await call(x.cookie, '/api/friends/request', { name: b });
    await call(y.cookie, '/api/friends/accept', { name: a });
    return { x, y };
  }

  it('friends can message; strangers cannot; unread counts and the live notice work', async () => {
    const { x, y } = await friends('Echo', 'Foxtrot');
    const meY = (await call(y.cookie, '/api/me')).json() as { accountId: string };
    const conn = new FakeConn();
    sessions.attach(conn, 'Foxtrot', undefined, `acct:${meY.accountId}`);

    const sent = await call(x.cookie, '/api/dms/foxtrot', { body: '  gg, rematch?\u0007  ' });
    expect(sent.statusCode).toBe(200);
    expect(conn.last('dm')).toEqual({ t: 'dm', from: 'Echo' });
    expect((await call(y.cookie, '/api/dms/unread')).json()).toEqual({ unread: 1 });
    const t = (await call(y.cookie, '/api/dms/Echo')).json() as {
      messages: { body: string; fromMe: boolean }[];
    };
    expect(t.messages).toEqual([expect.objectContaining({ body: 'gg, rematch?', fromMe: false })]);
    await call(y.cookie, '/api/dms/Echo/read', {});
    expect((await call(y.cookie, '/api/dms/unread')).json()).toEqual({ unread: 0 });
    expect((await call(x.cookie, '/api/dms')).json().conversations[0]).toMatchObject({
      name: 'Foxtrot',
      last: 'gg, rematch?',
      fromMe: true,
    });

    const stranger = await signup('Golf');
    expect((await call(stranger.cookie, '/api/dms/Echo', { body: 'hi' })).json().error).toBe(
      'not_friends',
    );
    expect((await call(x.cookie, '/api/dms/Foxtrot', { body: '   ' })).json().error).toBe('empty');
  });

  it('blocking ends the friendship and stops messages both ways; reports are stored', async () => {
    const { x, y } = await friends('Hotel', 'India');
    await call(x.cookie, '/api/dms/India', { body: 'send me 1 SOL' });
    const msgs = (await call(y.cookie, '/api/dms/Hotel')).json() as { messages: { id: string }[] };
    const rep = await call(y.cookie, '/api/report', {
      name: 'Hotel',
      reason: 'asking for SOL',
      messageId: msgs.messages[0]!.id,
    });
    expect(rep.statusCode).toBe(200);
    expect((await call(y.cookie, '/api/block', { name: 'Hotel' })).statusCode).toBe(200);
    expect((await call(x.cookie, '/api/dms/India', { body: 'hello?' })).json().error).toBe(
      'blocked',
    );
    expect((await call(y.cookie, '/api/dms/Hotel', { body: 'bye' })).json().error).toBe('blocked');
    expect((await call(x.cookie, '/api/friends')).json().friends).toEqual([]);
    // A blocked player cannot simply send a new friend request to get around it.
    expect((await call(x.cookie, '/api/friends/request', { name: 'India' })).json().error).toBe(
      'blocked',
    );
  });
});
