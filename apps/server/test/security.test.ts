import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBank, type Bank } from '../src/bank.js';
import { loadConfig } from '../src/config.js';
import { tx } from '../src/db/db.js';
import { Arena } from '../src/game/arena.js';
import { L, ensurePlayerAccount, playerBalanceCents, postEntry } from '../src/ledger/ledger.js';
import { HttpMailer, MemoryMailer } from '../src/mail/mailer.js';
import { SessionManager } from '../src/net/sessions.js';
import { buildApp, type App } from '../src/server.js';
import { DerivedKeyStore } from '../src/solana/keystore.js';
import {
  base32Decode,
  base32Encode,
  hotp,
  matchTotp,
  seal,
  stepAt,
  unseal,
} from '../src/auth/totp.js';
import { maskIp } from '../src/auth/security.js';
import { freshDb } from './db-helpers.js';
import { FakeChain } from './fake-chain.js';
import { silentLog } from './helpers.js';

// ------------------------------------------------------------ pure parts
describe('TOTP (RFC 6238, SHA-1, 6 digits)', () => {
  const key = Buffer.from('12345678901234567890', 'ascii');
  it('matches the RFC test vectors', () => {
    expect(hotp(key, stepAt(59_000))).toBe('287082');
    expect(hotp(key, stepAt(1_111_111_109_000))).toBe('081804');
    expect(hotp(key, stepAt(1_234_567_890_000))).toBe('005924');
  });
  it('accepts one step of drift, and never the same step twice', () => {
    const now = 1_700_000_000_000;
    const s = stepAt(now);
    expect(matchTotp(key, hotp(key, s), now, null)).toBe(s);
    expect(matchTotp(key, hotp(key, s - 1n), now, null)).toBe(s - 1n);
    expect(matchTotp(key, hotp(key, s + 1n), now, null)).toBe(s + 1n);
    expect(matchTotp(key, hotp(key, s - 2n), now, null)).toBeNull();
    expect(matchTotp(key, hotp(key, s), now, s)).toBeNull(); // replay
    expect(matchTotp(key, 'abcdef', now, null)).toBeNull();
  });
  it('base32 round-trips and seals secrets with tamper detection', () => {
    const raw = randomBytes(20);
    expect(base32Decode(base32Encode(raw)).equals(raw)).toBe(true);
    const k = randomBytes(32);
    const sealed = seal(k, 'JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(unseal(k, sealed)).toBe('JBSWY3DPEHPK3PXP');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => unseal(k, parts.join('.'))).toThrow();
    expect(() => unseal(randomBytes(32), sealed)).toThrow();
  });
  it('masks IPs in the session list', () => {
    expect(maskIp('203.0.113.42')).toBe('203.0.113.x');
    expect(maskIp('2001:db8:85a3:0:0:8a2e:370:7334')).toBe('2001:db8:85a3:…');
  });
});

describe('email providers', () => {
  it('Resend and Postmark get one JSON POST each; a rejection throws', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (ok: boolean) =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(ok ? '{}' : 'bad sender', { status: ok ? 200 : 422 });
      }) as typeof fetch;
    const m = { to: 'a@b.test', subject: 'Hi', text: 'hello', html: '<p>hello</p>' };
    await new HttpMailer('resend', 'key1', 'From <f@x.test>', silentLog, fake(true)).send(m);
    await new HttpMailer('postmark', 'tok2', 'From <f@x.test>', silentLog, fake(true)).send(m);
    expect(calls[0]?.url).toBe('https://api.resend.com/emails');
    expect((calls[0]?.init.headers as Record<string, string>)['authorization']).toBe('Bearer key1');
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      to: ['a@b.test'],
      subject: 'Hi',
    });
    expect(calls[1]?.url).toBe('https://api.postmarkapp.com/email');
    expect((calls[1]?.init.headers as Record<string, string>)['x-postmark-server-token']).toBe(
      'tok2',
    );
    await expect(
      new HttpMailer('resend', 'k', 'f@x.test', silentLog, fake(false)).send(m),
    ).rejects.toThrow(/422/);
  });
});

describe('config guards', () => {
  it('production needs a 2FA key; real mail needs an API key; mainnet needs real mail', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', CORS_ORIGINS: 'https://x.test' })).toThrow(
      /TOTP_KEY/,
    );
    expect(() => loadConfig({ MAIL_PROVIDER: 'resend' })).toThrow(/MAIL_API_KEY/);
    expect(() =>
      loadConfig({
        SOLANA_CLUSTER: 'mainnet',
        FLAG_MAINNET: 'true',
        PRICE_SOURCE: 'hermes',
        COMPANY_NAME: 'X Ltd',
        COMPANY_ADDRESS: '1 Street',
      }),
    ).toThrow(/real MAIL_PROVIDER/);
  });
});

// ------------------------------------------------------------- HTTP flows
const TERMS_DIR = join(import.meta.dirname, '..', 'terms');
let drop: () => Promise<void>;
let bank: Bank;
let app: App;
const mailer = new MemoryMailer();

beforeAll(async () => {
  const f = await freshDb();
  drop = f.drop;
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: f.url,
    TERMS_DIR,
    PRICE_SOURCE: 'fixed',
    RL_AUTH_PER_MIN: '1000',
    RL_WITHDRAW_PER_MIN: '1000',
    PUBLIC_BASE_URL: 'https://play.example.test',
  });
  bank = await startBank(config, silentLog, {
    chain: new FakeChain(),
    keystore: new DerivedKeyStore(randomBytes(32)),
    mailer,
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

const cookieOf = (raw: string | string[] | undefined, name: string): string => {
  for (const c of Array.isArray(raw) ? raw : raw ? [raw] : []) {
    const first = c.split(';')[0] ?? '';
    if (first.startsWith(`${name}=`) && first.length > name.length + 1) return first;
  }
  return '';
};
const post = (url: string, payload: Record<string, unknown>, cookie = '') =>
  app.fastify.inject({ method: 'POST', url, payload, headers: cookie ? { cookie } : {} });
const get = (url: string, cookie: string) =>
  app.fastify.inject({ method: 'GET', url, headers: { cookie } });

const PASSWORD = 'a long password';
async function signup(name: string): Promise<{ email: string; cookie: string; id: bigint }> {
  const terms = (await app.fastify.inject({ url: '/api/terms' })).json() as {
    version: number;
    hash: string;
  };
  const email = `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@t.test`;
  const r = await post('/api/auth/signup', {
    email,
    password: PASSWORD,
    displayName: name,
    ageConfirmed: true,
    termsAccepted: true,
    termsVersion: terms.version,
    termsHash: terms.hash,
  });
  expect(r.statusCode).toBe(200);
  const row = await bank.db.query<{ id: bigint }>('SELECT id FROM accounts WHERE email = $1', [
    email,
  ]);
  return {
    email,
    cookie: cookieOf(r.headers['set-cookie'], 'sid'),
    id: (row.rows[0] as { id: bigint }).id,
  };
}
async function signin(email: string, password = PASSWORD): Promise<string> {
  const r = await post('/api/auth/login', { email, password });
  expect(r.statusCode).toBe(200);
  return cookieOf(r.headers['set-cookie'], 'sid');
}
/** The token from the last email of this kind sent to `to`. */
function linkToken(to: string, kind: 'verify' | 'reset' | 'address'): string {
  const m = mailer.last(to);
  const hit = m?.text.match(new RegExp(`/#${kind}=([A-Za-z0-9_-]+)`));
  if (!hit?.[1]) throw new Error(`no ${kind} link in the last email to ${to}`);
  return hit[1];
}
const me = async (cookie: string) =>
  (await get('/api/me', cookie)).json() as Record<string, unknown>;
const security = async (cookie: string) =>
  (await get('/api/security', cookie)).json() as {
    emailVerified: boolean;
    twoFactor: boolean;
    withdrawalsFrozenUntil: string | null;
    sessions: { current: boolean; ip: string }[];
    addresses: { address: string; status: string }[];
    recoveryCodesLeft: number;
  };

describe('email verification', () => {
  it('signup sends a single-use link in the URL fragment that confirms the email', async () => {
    const a = await signup('Verify');
    expect((await me(a.cookie))['emailVerified']).toBe(false);
    const m = mailer.last(a.email);
    expect(m?.subject).toMatch(/Confirm your email/);
    expect(m?.text).toContain('https://play.example.test/#verify=');
    const token = linkToken(a.email, 'verify');
    expect((await post('/api/auth/verify', { token })).statusCode).toBe(200);
    expect((await me(a.cookie))['emailVerified']).toBe(true);
    expect((await post('/api/auth/verify', { token })).statusCode).toBe(400); // used up
    expect((await post('/api/security/verify/resend', {}, a.cookie)).json()).toEqual({
      result: 'already',
    });
  });
});

describe('password reset', () => {
  it('answers the same for unknown emails, and a reset signs out everywhere and pauses withdrawals', async () => {
    const before = mailer.sent.length;
    const unknown = await post('/api/auth/reset/request', { email: 'nobody@t.test' });
    expect(unknown.statusCode).toBe(200);
    expect(mailer.sent.length).toBe(before);

    const a = await signup('Resetter');
    const known = await post('/api/auth/reset/request', { email: a.email.toUpperCase() });
    expect(known.json()).toEqual(unknown.json());
    const token = linkToken(a.email, 'reset');

    // A weak password is refused without using up the link.
    expect((await post('/api/auth/reset', { token, password: 'short' })).json()).toMatchObject({
      error: 'weak_password',
    });
    expect(
      (await post('/api/auth/reset', { token, password: 'a brand new password' })).statusCode,
    ).toBe(200);
    expect((await get('/api/me', a.cookie)).statusCode).toBe(401); // old session revoked
    expect(
      (await post('/api/auth/reset', { token, password: 'another new password' })).statusCode,
    ).toBe(400);
    expect((await post('/api/auth/login', { email: a.email, password: PASSWORD })).statusCode).toBe(
      400,
    );

    const cookie = await signin(a.email, 'a brand new password');
    const s = await security(cookie);
    expect(s.emailVerified).toBe(true); // the reset proved the inbox
    expect(s.withdrawalsFrozenUntil).not.toBeNull();
    expect(mailer.last(a.email)?.subject).toMatch(/password was changed/);
  });

  it('an expired link does nothing', async () => {
    const a = await signup('Expired');
    await post('/api/auth/reset/request', { email: a.email });
    const token = linkToken(a.email, 'reset');
    await bank.db.query(
      `UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE account_id = $1`,
      [a.id.toString()],
    );
    expect(
      (await post('/api/auth/reset', { token, password: 'a brand new password' })).statusCode,
    ).toBe(400);
  });
});

describe('password change and sessions', () => {
  it('lists sessions, signs out other devices, and a change keeps only this device', async () => {
    const a = await signup('Sessions');
    const other = await signin(a.email);
    const s = await security(a.cookie);
    expect(s.sessions.length).toBe(2);
    expect(s.sessions.filter((x) => x.current).length).toBe(1);
    expect(s.sessions[0]?.ip).toMatch(/x$|…$/);

    expect((await post('/api/security/sessions/revoke-others', {}, a.cookie)).json()).toEqual({
      revoked: 1,
    });
    expect((await get('/api/me', other)).statusCode).toBe(401);

    const third = await signin(a.email);
    expect(
      (
        await post(
          '/api/security/password',
          { current: 'wrong password!', next: 'x'.repeat(12) },
          a.cookie,
        )
      ).json(),
    ).toEqual({ error: 'bad_password' });
    expect(
      (
        await post(
          '/api/security/password',
          { current: PASSWORD, next: 'a changed password' },
          a.cookie,
        )
      ).statusCode,
    ).toBe(200);
    expect((await get('/api/me', a.cookie)).statusCode).toBe(200); // this device stays
    expect((await get('/api/me', third)).statusCode).toBe(401);
    expect((await security(a.cookie)).withdrawalsFrozenUntil).not.toBeNull();
  });
});

async function turnOn2fa(cookie: string): Promise<{ key: Buffer; codes: string[] }> {
  const setup = (await post('/api/security/2fa/setup', {}, cookie)).json() as {
    secret: string;
    uri: string;
  };
  expect(setup.uri).toMatch(/^otpauth:\/\/totp\/Snake%20Arena%3A/);
  const key = base32Decode(setup.secret);
  expect((await post('/api/security/2fa/enable', { code: '000000' }, cookie)).statusCode).toBe(400);
  const on = await post(
    '/api/security/2fa/enable',
    { code: hotp(key, stepAt(Date.now())) },
    cookie,
  );
  expect(on.statusCode).toBe(200);
  return { key, codes: (on.json() as { recoveryCodes: string[] }).recoveryCodes };
}

describe('two-factor sign-in', () => {
  it('needs a code after the password; a code works once; recovery codes work once', async () => {
    const a = await signup('Twofa');
    const { key, codes } = await turnOn2fa(a.cookie);
    expect(codes).toHaveLength(10);
    expect(mailer.last(a.email)?.subject).toMatch(/Two-factor sign-in is on/);
    expect((await security(a.cookie)).twoFactor).toBe(true);
    const stored = await bank.db.query<{ enc: string }>(
      'SELECT totp_secret_enc AS enc FROM accounts WHERE id = $1',
      [a.id.toString()],
    );
    expect(stored.rows[0]?.enc).not.toContain(base32Encode(key)); // sealed at rest

    const login = await post('/api/auth/login', { email: a.email, password: PASSWORD });
    expect(login.json()).toEqual({ needs2fa: true });
    expect(cookieOf(login.headers['set-cookie'], 'sid')).toBe(''); // no session yet
    const mfa = cookieOf(login.headers['set-cookie'], 'mfa');
    expect(mfa).not.toBe('');

    // The code used to turn 2FA on cannot be replayed.
    const used = hotp(key, stepAt(Date.now()));
    const replay = await post('/api/auth/2fa', { code: used }, mfa);
    expect(replay.json()).toEqual({ error: 'bad_code' });
    const ok = await post('/api/auth/2fa', { code: codes[0] }, mfa);
    expect(ok.statusCode).toBe(200);
    const sid = cookieOf(ok.headers['set-cookie'], 'sid');
    expect((await get('/api/me', sid)).statusCode).toBe(200);
    // The ticket is spent, and so is the recovery code.
    expect((await post('/api/auth/2fa', { code: codes[1] }, mfa)).json()).toEqual({
      error: 'expired',
    });
    const again = await post('/api/auth/login', { email: a.email, password: PASSWORD });
    const mfa2 = cookieOf(again.headers['set-cookie'], 'mfa');
    expect((await post('/api/auth/2fa', { code: codes[0] }, mfa2)).json()).toEqual({
      error: 'bad_code',
    });
    expect((await security(sid)).recoveryCodesLeft).toBe(9);
  });

  it('a sign-in ticket allows five tries', async () => {
    const a = await signup('Tries');
    await turnOn2fa(a.cookie);
    const login = await post('/api/auth/login', { email: a.email, password: PASSWORD });
    const mfa = cookieOf(login.headers['set-cookie'], 'mfa');
    for (let i = 0; i < 5; i++) {
      expect((await post('/api/auth/2fa', { code: 'aaaaa-bbbbb' }, mfa)).json()).toEqual({
        error: 'bad_code',
      });
    }
    expect((await post('/api/auth/2fa', { code: 'aaaaa-bbbbb' }, mfa)).json()).toEqual({
      error: 'expired',
    });
  });

  it('turning 2FA off needs a code, emails the owner and pauses withdrawals', async () => {
    const a = await signup('Offer');
    const { codes } = await turnOn2fa(a.cookie);
    expect((await post('/api/security/2fa/disable', { code: '123456' }, a.cookie)).statusCode).toBe(
      400,
    );
    expect((await post('/api/security/2fa/disable', { code: codes[3] }, a.cookie)).statusCode).toBe(
      200,
    );
    const s = await security(a.cookie);
    expect(s.twoFactor).toBe(false);
    expect(s.withdrawalsFrozenUntil).not.toBeNull();
    expect(mailer.last(a.email)?.subject).toMatch(/turned off/);
  });
});

async function credit(id: bigint, amount: bigint): Promise<void> {
  await ensurePlayerAccount(bank.db, id);
  await tx(bank.db, (t) =>
    postEntry(t, {
      kind: 'dev_credit',
      correlationId: randomUUID(),
      memo: { note: 'test credit' },
      postings: [
        { code: L.fxUsd, currency: 'USD', amount },
        { code: L.player(id), currency: 'USD', amount: -amount },
      ],
    }),
  );
}
const withdraw = (cookie: string, amountCents: string, toAddress: string, code?: string) =>
  post(
    '/api/wallet/withdraw',
    { amountCents, toAddress, clientKey: randomUUID(), ...(code ? { code } : {}) },
    cookie,
  );

describe('withdrawal address book', () => {
  it('only pays saved addresses that were confirmed by email and passed the hold', async () => {
    const a = await signup('Addresses');
    await credit(a.id, 10_000n);
    const dest = Keypair.generate().publicKey.toBase58();

    expect((await withdraw(a.cookie, '500', dest)).json()).toEqual({ error: 'address_not_saved' });

    const add = await post('/api/wallet/addresses', { address: dest, label: 'Phantom' }, a.cookie);
    expect(add.statusCode).toBe(200);
    const usableAfter = new Date((add.json() as { usableAfter: string }).usableAfter).getTime();
    expect(usableAfter - Date.now()).toBeGreaterThan(23.9 * 3600_000);
    expect(mailer.last(a.email)?.text).toContain(dest);
    expect((await withdraw(a.cookie, '500', dest)).json()).toEqual({
      error: 'address_unconfirmed',
    });

    // The link shows which address it confirms before it is used.
    const token = linkToken(a.email, 'address');
    expect((await post('/api/wallet/addresses/confirm', { token, preview: true })).json()).toEqual({
      address: dest,
    });
    expect((await post('/api/wallet/addresses/confirm', { token })).statusCode).toBe(200);
    expect((await post('/api/wallet/addresses/confirm', { token })).statusCode).toBe(400);
    expect((await me(a.cookie))['emailVerified']).toBe(true);
    expect((await withdraw(a.cookie, '500', dest)).json()).toEqual({ error: 'address_on_hold' });

    await bank.db.query(
      `UPDATE withdrawal_addresses SET usable_after = now() - interval '1 minute' WHERE account_id = $1`,
      [a.id.toString()],
    );
    expect((await security(a.cookie)).addresses[0]?.status).toBe('ready');
    const ok = await withdraw(a.cookie, '500', dest);
    expect(ok.statusCode).toBe(200);
    expect(await playerBalanceCents(bank.db, a.id)).toBe(9_500n);

    // Over the 2FA threshold without 2FA: refused before anything is booked.
    expect((await withdraw(a.cookie, '6000', dest)).json()).toEqual({
      error: 'two_factor_required',
    });
    // A removed address can no longer be paid.
    await post('/api/wallet/addresses/remove', { address: dest }, a.cookie);
    expect((await withdraw(a.cookie, '500', dest)).json()).toEqual({ error: 'address_not_saved' });
  });

  it('refuses our own addresses, duplicates and too many addresses', async () => {
    const a = await signup('Book');
    const dep = (await get('/api/wallet/deposit', a.cookie)).json() as { address: string };
    expect(
      (await post('/api/wallet/addresses', { address: dep.address }, a.cookie)).json(),
    ).toEqual({
      error: 'own_address',
    });
    expect(
      (await post('/api/wallet/addresses', { address: 'not-an-address' }, a.cookie)).json(),
    ).toEqual({
      error: 'invalid_address',
    });
    const one = Keypair.generate().publicKey.toBase58();
    await post('/api/wallet/addresses', { address: one }, a.cookie);
    // Adding it again while unconfirmed resends the email, keeping the original hold.
    const again = await post('/api/wallet/addresses', { address: one }, a.cookie);
    expect(again.json()).toMatchObject({ ok: true, resent: true });
    await post('/api/wallet/addresses/confirm', { token: linkToken(a.email, 'address') });
    expect((await post('/api/wallet/addresses', { address: one }, a.cookie)).json()).toEqual({
      error: 'already_saved',
    });
    // At most five address emails an hour, so the site can't be used to flood an inbox.
    for (let i = 0; i < 3; i++)
      await post(
        '/api/wallet/addresses',
        { address: Keypair.generate().publicKey.toBase58() },
        a.cookie,
      );
    expect(
      (
        await post(
          '/api/wallet/addresses',
          { address: Keypair.generate().publicKey.toBase58() },
          a.cookie,
        )
      ).json(),
    ).toEqual({ error: 'rate_limited' });
    // And at most five saved addresses.
    await bank.db.query(
      `UPDATE email_tokens SET created_at = now() - interval '2 hours' WHERE account_id = $1`,
      [a.id.toString()],
    );
    await post(
      '/api/wallet/addresses',
      { address: Keypair.generate().publicKey.toBase58() },
      a.cookie,
    );
    expect((await security(a.cookie)).addresses).toHaveLength(5);
    expect(
      (
        await post(
          '/api/wallet/addresses',
          { address: Keypair.generate().publicKey.toBase58() },
          a.cookie,
        )
      ).json(),
    ).toEqual({ error: 'address_limit' });
  });

  it('pauses withdrawals after a password change, and with 2FA on every withdrawal needs a code', async () => {
    const a = await signup('Frozen');
    await credit(a.id, 10_000n);
    const dest = Keypair.generate().publicKey.toBase58();
    await post('/api/wallet/addresses', { address: dest }, a.cookie);
    await post('/api/wallet/addresses/confirm', { token: linkToken(a.email, 'address') });
    await bank.db.query(
      `UPDATE withdrawal_addresses SET usable_after = now() - interval '1 minute' WHERE account_id = $1`,
      [a.id.toString()],
    );
    const { key } = await turnOn2fa(a.cookie);
    expect((await withdraw(a.cookie, '500', dest)).json()).toEqual({ error: 'code_required' });
    expect((await withdraw(a.cookie, '500', dest, '000000')).json()).toEqual({ error: 'bad_code' });
    // Enabling used this step; the next step's code is accepted (one step of drift).
    const next = hotp(key, stepAt(Date.now()) + 1n);
    expect((await withdraw(a.cookie, '6000', dest, next)).statusCode).toBe(200);

    await post(
      '/api/security/password',
      { current: PASSWORD, next: 'a changed password' },
      a.cookie,
    );
    await bank.db.query('UPDATE accounts SET totp_last_step = NULL WHERE id = $1', [
      a.id.toString(),
    ]);
    const code = hotp(key, stepAt(Date.now()));
    expect((await withdraw(a.cookie, '500', dest, code)).json()).toEqual({
      error: 'withdrawals_frozen',
    });
  });
});

describe('status page', () => {
  it('reports each part of the service and the incident history', async () => {
    await bank.db.query(
      `INSERT INTO status_incidents (title, body, severity, resolved_at, resolution)
       VALUES ('Slow withdrawals', 'The RPC provider was slow.', 'minor', now(), 'Switched provider.')`,
    );
    const r = (await app.fastify.inject({ url: '/api/status/summary' })).json() as {
      components: { id: string; state: string }[];
      incidents: { title: string; resolvedAt: string | null }[];
    };
    const ids = r.components.map((c) => c.id);
    expect(ids).toEqual(['game', 'database', 'price', 'deposits', 'withdrawals']);
    expect(r.components.find((c) => c.id === 'database')?.state).toBe('ok');
    expect(r.components.find((c) => c.id === 'game')?.state).toBe('ok');
    expect(r.incidents[0]).toMatchObject({ title: 'Slow withdrawals' });
    expect(r.incidents[0]?.resolvedAt).not.toBeNull();
  });
});
