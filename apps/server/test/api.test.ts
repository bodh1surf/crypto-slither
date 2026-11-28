import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { LAMPORTS_PER_SOL, PROTOCOL_VERSION, type ServerControl } from '@arena/shared';
import { startBank, type Bank } from '../src/bank.js';
import { loadConfig } from '../src/config.js';
import { publishTerms, loadTerms } from '../src/auth/terms.js';
import { tx, type Db } from '../src/db/db.js';
import { L, postEntry } from '../src/ledger/ledger.js';
import { Arena } from '../src/game/arena.js';
import { SessionManager } from '../src/net/sessions.js';
import { buildApp, type App } from '../src/server.js';
import { DerivedKeyStore } from '../src/solana/keystore.js';
import { freshDb } from './db-helpers.js';
import { FakeChain } from './fake-chain.js';
import { silentLog } from './helpers.js';

const WEBHOOK_SECRET = 'test-webhook-secret-0123456789';
const TERMS_DIR = join(import.meta.dirname, '..', 'terms');

let db: Db;
let drop: () => Promise<void>;
let bank: Bank;
let app: App;
let base: string;
const chain = new FakeChain();

beforeAll(async () => {
  const f = await freshDb();
  db = f.db;
  drop = f.drop;
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: f.url,
    TERMS_DIR,
    PRICE_SOURCE: 'fixed',
    HELIUS_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RL_AUTH_PER_MIN: '1000',
    RL_DEPOSIT_ADDR_PER_MIN: '1000',
    RL_WS_CONNECT_PER_MIN: '1000',
    COMPANY_NAME: 'Test Co Ltd',
    COMPANY_ADDRESS: '1 Test Street',
  });
  bank = await startBank(config, silentLog, {
    chain,
    keystore: new DerivedKeyStore(randomBytes(32)),
  });
  const sessions = new SessionManager();
  const arena = new Arena({ id: 't', seed: 1, log: silentLog });
  app = await buildApp({
    config,
    log: silentLog,
    game: arena,
    sessions,
    resolveAccount: bank.resolveAccount,
    registerRoutes: bank.registerRoutes,
    wsLimiter: bank.wsLimiter,
  });
  await app.fastify.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.fastify.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  base = `127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await app.fastify.close();
  await bank.stop();
  await drop();
});

async function terms(): Promise<{ version: number; hash: string; markdown: string }> {
  return (await app.fastify.inject({ url: '/api/terms' })).json();
}

let n = 0;
async function signupBody(over: Record<string, unknown> = {}) {
  const t = await terms();
  n++;
  return {
    email: `player${n}-${randomBytes(3).toString('hex')}@example.test`,
    password: 'correct horse battery',
    displayName: `Player${n}`,
    ageConfirmed: true,
    termsAccepted: true,
    termsVersion: t.version,
    termsHash: t.hash,
    ...over,
  };
}

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const sc = res.headers['set-cookie'];
  const first = Array.isArray(sc) ? (sc[0] as string) : (sc as string);
  return first.split(';')[0] as string;
}

describe('terms', () => {
  it('serves the current versioned Terms with company details filled in', async () => {
    const t = await terms();
    expect(t.version).toBe(1);
    expect(t.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(t.markdown).toContain('Test Co Ltd');
    expect(t.markdown).toContain('## 5. Fees');
    expect(t.markdown.toLowerCase()).not.toMatch(/\b(regulated|licensed|registered)\b/);
  });

  it('refuses to boot if published Terms text changed without a version bump', async () => {
    const changed = loadTerms(TERMS_DIR, { COMPANY_NAME: 'Different Co', COMPANY_ADDRESS: 'x' });
    await expect(publishTerms(db, changed)).rejects.toThrow(/Publish changes as v2/);
  });
});

describe('signup and login', () => {
  it('requires 18+ confirmation and Terms acceptance', async () => {
    const noAge = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: await signupBody({ ageConfirmed: false }),
    });
    expect(noAge.statusCode).toBe(400);
    expect(noAge.json().error).toBe('age_not_confirmed');
    const noTerms = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: await signupBody({ termsAccepted: false }),
    });
    expect(noTerms.json().error).toBe('terms_not_accepted');
    const stale = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: await signupBody({ termsHash: 'f'.repeat(64) }),
    });
    expect(stale.json().error).toBe('terms_outdated');
  });

  it('records age confirmation and Terms acceptance with version, hash, timestamp and IP', async () => {
    const body = await signupBody();
    const res = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: body,
      remoteAddress: '203.0.113.9',
    });
    expect(res.statusCode).toBe(200);
    const acc = (
      await db.query<{ id: bigint; age_confirmed_at: Date; age_confirmed_ip: string }>(
        'SELECT id, age_confirmed_at, host(age_confirmed_ip) AS age_confirmed_ip FROM accounts WHERE email = $1',
        [body.email],
      )
    ).rows[0]!;
    expect(acc.age_confirmed_at).toBeInstanceOf(Date);
    expect(acc.age_confirmed_ip).toBe('203.0.113.9');
    const ta = (
      await db.query<{ version: number; content_hash: string; ip: string; accepted_at: Date }>(
        'SELECT version, content_hash, host(ip) AS ip, accepted_at FROM terms_acceptances WHERE account_id = $1',
        [acc.id.toString()],
      )
    ).rows[0]!;
    expect(ta.version).toBe(1);
    expect(ta.content_hash).toBe(body.termsHash);
    expect(ta.ip).toBe('203.0.113.9');
    // Session cookie is httpOnly and SameSite=Lax.
    const sc = String(res.headers['set-cookie']);
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
  });

  it('logs in, reports /api/me, rejects bad passwords and duplicate emails, logs out', async () => {
    const body = await signupBody();
    await app.fastify.inject({ method: 'POST', url: '/api/auth/signup', payload: body });
    const dup = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { ...body, email: body.email.toUpperCase() },
    });
    expect(dup.json().error).toBe('email_taken');
    const bad = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: body.email, password: 'wrong password!' },
    });
    expect(bad.json().error).toBe('bad_credentials');
    const ok = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: body.email, password: body.password },
    });
    const cookie = cookieFrom(ok);
    const me = await app.fastify.inject({ url: '/api/me', headers: { cookie } });
    expect(me.json()).toMatchObject({
      displayName: body.displayName,
      balanceCents: '0',
      needsTermsAcceptance: false,
    });
    await app.fastify.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect((await app.fastify.inject({ url: '/api/me', headers: { cookie } })).statusCode).toBe(
      401,
    );
  });
});

describe('wallet', () => {
  it('issues a deposit address with a Solana Pay URI, and credits a webhook-reported deposit', async () => {
    const res = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: await signupBody(),
    });
    const cookie = cookieFrom(res);
    const dep = (
      await app.fastify.inject({ url: '/api/wallet/deposit', headers: { cookie } })
    ).json();
    expect(dep.solanaPayUri).toBe(
      `solana:${dep.address}?label=Snake%20Arena&message=Deposit%20to%20your%20Snake%20Arena%20balance`,
    );
    expect(dep.cluster).toBe('devnet');

    const sig = chain.deposit(dep.address, LAMPORTS_PER_SOL);
    const unauth = await app.fastify.inject({
      method: 'POST',
      url: '/webhooks/helius',
      payload: [{ signature: sig }],
      headers: { authorization: 'nope' },
    });
    expect(unauth.statusCode).toBe(401);
    const hook = await app.fastify.inject({
      method: 'POST',
      url: '/webhooks/helius',
      payload: [{ signature: sig }],
      headers: { authorization: WEBHOOK_SECRET },
    });
    expect(hook.json()).toEqual({ queued: 1 });
    // Processing is async; poll /api/me.
    let bal = '0';
    for (let i = 0; i < 50 && bal === '0'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      bal = (await app.fastify.inject({ url: '/api/me', headers: { cookie } })).json().balanceCents;
    }
    expect(bal).toBe('15000'); // 1 SOL at the fixed $150
    const hist = (
      await app.fastify.inject({ url: '/api/wallet/deposits', headers: { cookie } })
    ).json();
    expect(hist[0]).toMatchObject({ signature: sig, status: 'credited', usdCents: '15000' });
  });

  it('requires sign-in for wallet routes', async () => {
    expect((await app.fastify.inject({ url: '/api/wallet/deposit' })).statusCode).toBe(401);
  });

  it('publishes reserves and the hot wallet address', async () => {
    const r = (await app.fastify.inject({ url: '/api/reserves' })).json();
    expect(r.hotWalletAddress).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(BigInt(r.ratioBps)).toBeGreaterThanOrEqual(10000n);
    const t = (await app.fastify.inject({ url: '/api/trust' })).json();
    expect(t).toMatchObject({ company: 'Test Co Ltd', address: '1 Test Street', termsVersion: 1 });
  });
});

describe('global stats', () => {
  it('reports the total paid out to players: net cash-outs only, after the fee', async () => {
    const post = (kind: string, memo: Record<string, string>) =>
      tx(db, (t) =>
        postEntry(t, {
          kind,
          correlationId: randomUUID(),
          memo,
          postings: [
            { code: L.fxUsd, currency: 'USD', amount: 1n },
            { code: L.rake, currency: 'USD', amount: -1n },
          ],
        }),
      );
    await post('cashout', { net: '450', gross: '500', rake: '50' });
    await post('cashout', { net: '1200', gross: '1400', rake: '200' });
    await post('fault_refund', { amount: '999' }); // a refund is not winnings
    const r = (await app.fastify.inject({ url: '/api/stats/global' })).json() as {
      playerWinningsCents: string;
      players: number;
    };
    expect(r.playerWinningsCents).toBe('1650');
    expect(typeof r.players).toBe('number');
  });
});

describe('game socket with accounts', () => {
  function connect(cookie?: string): Promise<{ ws: WebSocket; msgs: ServerControl[] }> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://${base}/ws`, cookie ? { headers: { cookie } } : {});
      const msgs: ServerControl[] = [];
      ws.on('message', (d: Buffer, bin: boolean) => {
        if (!bin) msgs.push(JSON.parse(d.toString()) as ServerControl);
      });
      ws.on('open', () => resolve({ ws, msgs }));
    });
  }
  const until = async (fn: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
  };

  it('identifies signed-in players by account and enforces one session per account', async () => {
    const body = await signupBody();
    const res = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: body,
    });
    const cookie = cookieFrom(res);
    const a = await connect(cookie);
    a.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: 'ignored-name' }));
    await until(() => a.msgs.some((m) => m.t === 'welcome'));
    const w = a.msgs.find((m) => m.t === 'welcome') as Extract<ServerControl, { t: 'welcome' }>;
    expect(w.signedIn).toBe(true);
    expect(w.token).toBeNull();
    // Same account from another device, no guest token: the first session is kicked.
    const b = await connect(cookie);
    b.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: 'x' }));
    await until(() => a.msgs.some((m) => m.t === 'kicked'));
    expect(a.msgs.find((m) => m.t === 'kicked')).toEqual({ t: 'kicked', reason: 'new_session' });
    a.ws.close();
    b.ws.close();
  });

  it('guests still play without an account', async () => {
    const g = await connect();
    g.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: 'guest' }));
    await until(() => g.msgs.some((m) => m.t === 'welcome'));
    const w = g.msgs.find((m) => m.t === 'welcome') as Extract<ServerControl, { t: 'welcome' }>;
    expect(w.signedIn).toBe(false);
    expect(w.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    g.ws.close();
  });
});
