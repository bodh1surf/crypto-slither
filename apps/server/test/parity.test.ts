import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASHOUT_RECLICK_COOLDOWN_TICKS, TIERS, type ServerControl } from '@arena/shared';
import { startBank, type Bank } from '../src/bank.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db/db.js';
import { Arena } from '../src/game/arena.js';
import { GameRouter } from '../src/game/router.js';
import { SessionManager } from '../src/net/sessions.js';
import { buildApp, type App } from '../src/server.js';
import { DerivedKeyStore } from '../src/solana/keystore.js';
import type { GoogleIdentity } from '../src/auth/google.js';
import { freshDb } from './db-helpers.js';
import { FakeChain } from './fake-chain.js';
import { FakeConn, silentLog } from './helpers.js';

const TERMS_DIR = join(import.meta.dirname, '..', 'terms');
let db: Db;
let drop: () => Promise<void>;
let bank: Bank;
let app: App;
/** What the fake Google returns for the next exchange. */
let nextGoogle: GoogleIdentity = { sub: 'g-1', email: 'new@gmail.test', name: 'Newbie' };

beforeAll(async () => {
  const f = await freshDb();
  db = f.db;
  drop = f.drop;
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: f.url,
    TERMS_DIR,
    PRICE_SOURCE: 'fixed',
    RL_AUTH_PER_MIN: '1000',
    GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: 'http://localhost:5173',
    COOKIE_SECRET: 'x'.repeat(40),
    DISCORD_URL: 'https://discord.gg/example',
  });
  bank = await startBank(config, silentLog, {
    chain: new FakeChain(),
    keystore: new DerivedKeyStore(randomBytes(32)),
    googleExchange: async (code) => {
      if (code !== 'good-code') throw new Error('bad code');
      return nextGoogle;
    },
  });
  app = await buildApp({
    config,
    log: silentLog,
    game: new Arena({ id: 't', seed: 1, log: silentLog }),
    sessions: new SessionManager(),
    resolveAccount: bank.resolveAccount,
    registerRoutes: bank.registerRoutes,
  });
});
afterAll(async () => {
  await app.fastify.close();
  await bank.stop();
  await drop();
});

const cookies = (res: { headers: Record<string, unknown> }): Record<string, string> => {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? (raw as string[]) : raw ? [raw as string] : [];
  return Object.fromEntries(
    list.map((c) => (c.split(';')[0] as string).split('=') as [string, string]),
  );
};
const header = (c: Record<string, string>): string =>
  Object.entries(c)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

async function googleRound(
  code = 'good-code',
): Promise<{ location: string; jar: Record<string, string> }> {
  const start = await app.fastify.inject({ url: '/api/auth/google/start' });
  expect(start.statusCode).toBe(302);
  const loc = new URL(start.headers.location as string);
  expect(loc.host).toBe('accounts.google.com');
  expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
  expect(loc.searchParams.get('redirect_uri')).toBe(
    'http://localhost:5173/api/auth/google/callback',
  );
  const jar = cookies(start);
  const cb = await app.fastify.inject({
    url: `/api/auth/google/callback?code=${code}&state=${loc.searchParams.get('state') ?? ''}`,
    headers: { cookie: header(jar) },
  });
  return { location: cb.headers.location as string, jar: { ...jar, ...cookies(cb) } };
}

describe('Google sign-in', () => {
  it('is advertised, and the lobby exposes the Discord link', async () => {
    expect((await app.fastify.inject({ url: '/api/auth/providers' })).json()).toEqual({
      google: true,
    });
    expect((await app.fastify.inject({ url: '/api/lobby' })).json()).toEqual({
      discordUrl: 'https://discord.gg/example',
    });
  });

  it('a new Google player finishes signup with 18+ and Terms, then is signed in', async () => {
    nextGoogle = { sub: 'g-new', email: 'fresh@gmail.test', name: 'Fresh' };
    const { location, jar } = await googleRound();
    expect(location).toBe('/?complete=google');
    const pending = await app.fastify.inject({
      url: '/api/auth/google/pending',
      headers: { cookie: header(jar) },
    });
    expect(pending.json()).toEqual({ email: 'fresh@gmail.test', name: 'Fresh' });
    const terms = (await app.fastify.inject({ url: '/api/terms' })).json() as {
      version: number;
      hash: string;
    };
    const noAge = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/google/complete',
      headers: { cookie: header(jar) },
      payload: {
        displayName: 'Fresh',
        ageConfirmed: false,
        termsAccepted: true,
        termsVersion: terms.version,
        termsHash: terms.hash,
      },
    });
    expect(noAge.json().error).toBe('age_not_confirmed');
    const ok = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/google/complete',
      headers: { cookie: header(jar) },
      payload: {
        displayName: 'Fresh',
        ageConfirmed: true,
        termsAccepted: true,
        termsVersion: terms.version,
        termsHash: terms.hash,
      },
    });
    expect(ok.statusCode).toBe(200);
    const sid = cookies(ok)['sid'] as string;
    const me = (
      await app.fastify.inject({ url: '/api/me', headers: { cookie: `sid=${sid}` } })
    ).json();
    expect(me).toMatchObject({ displayName: 'Fresh', needsTermsAcceptance: false });
    const ta = await db.query(
      `SELECT 1 FROM terms_acceptances t JOIN accounts a ON a.id = t.account_id WHERE a.google_sub = 'g-new'`,
    );
    expect(ta.rowCount).toBe(1);
    // Signing in with Google again goes straight in.
    const again = await googleRound();
    expect(again.location).toBe('/');
    expect(again.jar['sid']).toBeTruthy();
  });

  it('links to an existing email account, and Google-only accounts cannot use a password', async () => {
    const terms = (await app.fastify.inject({ url: '/api/terms' })).json() as {
      version: number;
      hash: string;
    };
    await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'both@gmail.test',
        password: 'a long password',
        displayName: 'Both',
        ageConfirmed: true,
        termsAccepted: true,
        termsVersion: terms.version,
        termsHash: terms.hash,
      },
    });
    nextGoogle = { sub: 'g-both', email: 'both@gmail.test', name: 'Both' };
    expect((await googleRound()).location).toBe('/');
    const googleOnly = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'fresh@gmail.test', password: '' },
    });
    expect(googleOnly.json().error).toBe('bad_credentials');
  });

  it('rejects a forged state, a missing cookie, and a failed exchange', async () => {
    const forged = await app.fastify.inject({
      url: '/api/auth/google/callback?code=good-code&state=forged',
    });
    expect(forged.headers.location).toBe('/?auth=failed');
    expect((await googleRound('bad-code')).location).toBe('/?auth=failed');
  });
});

describe('display name', () => {
  it('can be changed within the rules', async () => {
    nextGoogle = { sub: 'g-name', email: 'name@gmail.test', name: 'Namer' };
    const { jar } = await googleRound();
    const terms = (await app.fastify.inject({ url: '/api/terms' })).json() as {
      version: number;
      hash: string;
    };
    const ok = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/google/complete',
      headers: { cookie: header(jar) },
      payload: {
        displayName: 'Namer',
        ageConfirmed: true,
        termsAccepted: true,
        termsVersion: terms.version,
        termsHash: terms.hash,
      },
    });
    const sid = `sid=${cookies(ok)['sid'] as string}`;
    expect(
      (
        await app.fastify.inject({
          method: 'POST',
          url: '/api/me/name',
          headers: { cookie: sid },
          payload: { displayName: 'x' },
        })
      ).json().error,
    ).toBe('invalid_name');
    await app.fastify.inject({
      method: 'POST',
      url: '/api/me/name',
      headers: { cookie: sid },
      payload: { displayName: 'Renamed' },
    });
    expect(
      (await app.fastify.inject({ url: '/api/me', headers: { cookie: sid } })).json().displayName,
    ).toBe('Renamed');
  });
});

describe('stake tiers', () => {
  it('moves players between tier arenas, never while they are alive', () => {
    const sessions = new SessionManager();
    const one = new Arena({ id: 'usd1', seed: 1, log: silentLog, tier: TIERS.usd1 });
    const ten = new Arena({ id: 'usd10', seed: 2, log: silentLog, tier: TIERS.usd10 });
    const router = new GameRouter(
      one,
      { enabled: false, maxSessions: 0, bots: 0, skill: 0 },
      silentLog,
      [ten],
    );
    const conn = new FakeConn();
    const { player } = sessions.attach(conn, 'p', undefined);
    router.join(player, false);
    router.control(player, { t: 'selectTier', tier: 'usd10' });
    expect(conn.last('arena')).toMatchObject({ tier: 'usd10', stakeCents: '1000' });
    router.control(player, { t: 'respawn' });
    expect(ten.snakes.size).toBe(1);
    router.control(player, { t: 'selectTier', tier: 'usd1' });
    expect(conn.last('entryRejected')?.reason).toBe('tier_unavailable'); // alive in $10
    router.control(player, { t: 'selectTier', tier: 'usd100' });
    expect(conn.last('entryRejected')?.reason).toBe('tier_unavailable'); // not enabled
  });

  it('hold-to-cash-out: releasing early cancels with the re-click cooldown', () => {
    const sessions = new SessionManager();
    const arena = new Arena({ id: 'usd1', seed: 3, log: silentLog });
    const conn = new FakeConn();
    const { player } = sessions.attach(conn, 'p', undefined);
    arena.join(player, false);
    arena.spawn(player);
    arena.control(player, { t: 'cashout' }); // key down
    arena.tick();
    arena.control(player, { t: 'cashoutCancel' }); // key up before 3 s
    const msg = conn.last('cashoutCancelled') as Extract<ServerControl, { t: 'cashoutCancelled' }>;
    expect(msg.cooldownUntilTick).toBe(arena.tickNo + CASHOUT_RECLICK_COOLDOWN_TICKS);
  });
});
