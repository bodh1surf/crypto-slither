/**
 * HTTP API for accounts, Terms, wallet and the public trust surface.
 * Registered only when a database is configured.
 */
import { timingSafeEqual } from 'node:crypto';
import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { formatSol, lamports, type ServerControl } from '@arena/shared';
import {
  AuthError,
  acceptedTermsVersion,
  findGoogleAccount,
  setDisplayName,
  signupWithGoogle,
  createSession,
  login,
  recordTermsAcceptance,
  resolveSession,
  revokeSession,
  signup,
  type SessionAccount,
} from './auth/accounts.js';
import type { TermsDoc } from './auth/terms.js';
import { COMPANY_ADDRESS_UNSET, COMPANY_NAME_UNSET, type Config } from './config.js';
import type { Db } from './db/db.js';
import { playerBalanceCents } from './ledger/ledger.js';
import type { RateLimiter } from './net/rateLimit.js';
import type { Custody } from './solana/custody.js';
import { extractSignatures, type DepositService } from './solana/deposits.js';
import type { WithdrawalService } from './solana/withdrawals.js';
import {
  acceptFriend,
  listFriends,
  publicProfile,
  removeFriend,
  requestFriend,
} from './auth/friends.js';
import {
  block,
  conversations,
  markRead,
  report,
  sendMessage,
  thread,
  unblock,
  unreadCount,
} from './auth/messages.js';
import { buySkin, equipSkin, equippedSkin, ownedSkins } from './auth/cosmetics.js';
import {
  authorizeUrl,
  pkcePair,
  type GoogleConfig,
  type GoogleExchanger,
  type GoogleIdentity,
} from './auth/google.js';
import { randomBytes } from 'node:crypto';
import { accountProgress, setLeaderboardVisibility, type Leaderboard } from './auth/progress.js';
import type { Logger } from './logger.js';
import { DEFAULT_SKIN, SKINS } from '@arena/shared';
import type { AccountSecurity } from './auth/security.js';
import { registerSecurityApi, startTwoFactor } from './securityApi.js';
import { registerStatusApi, type StatusDeps } from './statusApi.js';

export const SESSION_COOKIE = 'sid';

export interface ApiDeps {
  config: Config;
  db: Db;
  terms: TermsDoc;
  deposits: DepositService;
  custody: Custody;
  withdrawals: WithdrawalService;
  leaderboard: Leaderboard;
  log: Logger;
  security: AccountSecurity;
  status: Omit<StatusDeps, 'db'>;
  /** Present only when Google sign-in is fully configured. */
  google?: { cfg: GoogleConfig; exchange: GoogleExchanger };
  limiters: {
    auth: RateLimiter;
    depositAddr: RateLimiter;
    withdraw: RateLimiter;
    dm?: RateLimiter;
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    account: SessionAccount | null;
  }
  interface FastifyInstance {
    /** Set by buildApp: whether an account has a live game connection. */
    isOnline?: (accountId: bigint) => boolean;
    /** Set by buildApp: push a control message to an account's live game connection. */
    notify?: (accountId: bigint, m: ServerControl) => void;
    /** Set by buildApp: live game numbers for the status page. */
    gameStats?: () => Record<string, number>;
  }
}

function secretEquals(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '');

export async function registerApi(app: FastifyInstance, d: ApiDeps): Promise<void> {
  const { config, db, terms } = d;
  const secure = config.COOKIE_SECURE ?? config.NODE_ENV !== 'development';
  const origins = config.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // Signed cookies (OAuth state) need a secret; session cookies are random tokens and need none.
  await app.register(cookie, config.COOKIE_SECRET ? { secret: config.COOKIE_SECRET } : {});
  app.decorateRequest('account', null);

  app.addHook('preHandler', async (req) => {
    req.account = await resolveSession(db, req.cookies[SESSION_COOKIE]);
  });

  // CSRF: state-changing requests must come from an allowed origin (cookies are SameSite=Lax too).
  app.addHook('preHandler', async (req, reply) => {
    if (req.method === 'GET' || req.url.startsWith('/webhooks/')) return;
    const origin = req.headers.origin;
    if (origins.length > 0 && (!origin || !origins.includes(origin))) {
      return reply.code(403).send({ error: 'bad_origin' });
    }
    return undefined;
  });

  const requireAccount = (req: FastifyRequest, reply: FastifyReply): SessionAccount | null => {
    if (!req.account) {
      void reply.code(401).send({ error: 'not_signed_in' });
      return null;
    }
    return req.account;
  };

  const setSession = (reply: FastifyReply, token: string): void => {
    void reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: config.SESSION_TTL_DAYS * 86400,
    });
  };

  const newSession = (req: FastifyRequest, accountId: bigint): Promise<string> =>
    createSession(
      db,
      accountId,
      req.ip,
      config.SESSION_TTL_DAYS,
      req.headers['user-agent'] ?? null,
    );

  const authError = (reply: FastifyReply, err: unknown): FastifyReply => {
    if (err instanceof AuthError)
      return reply.code(400).send({ error: err.code, message: err.message });
    throw err;
  };

  // ------------------------------------------------------------- terms
  app.get('/api/terms', async () => ({
    version: terms.version,
    hash: terms.hash,
    markdown: terms.markdown,
  }));

  app.post('/api/terms/accept', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (b['version'] !== terms.version || b['hash'] !== terms.hash || b['accepted'] !== true) {
      return reply.code(400).send({ error: 'terms_outdated' });
    }
    await recordTermsAcceptance(
      db,
      acc.accountId,
      terms,
      req.ip,
      req.headers['user-agent'] ?? null,
    );
    return { ok: true };
  });

  // -------------------------------------------------------------- auth
  app.post('/api/auth/signup', async (req, reply) => {
    if (!(await d.limiters.auth.take(`auth:${req.ip}`)))
      return reply.code(429).send({ error: 'rate_limited' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const id = await signup(db, terms, {
        email: str(b['email']),
        password: str(b['password'], 200),
        displayName: str(b['displayName'], 40),
        ageConfirmed: b['ageConfirmed'] === true,
        termsAccepted: b['termsAccepted'] === true,
        termsVersion: typeof b['termsVersion'] === 'number' ? b['termsVersion'] : -1,
        termsHash: str(b['termsHash'], 100),
        ip: req.ip,
        userAgent: req.headers['user-agent'] ?? null,
      });
      setSession(reply, await newSession(req, id));
      // A link to confirm the email (needed before withdrawing). Never blocks signup.
      void d.security.sendVerification(id).catch(() => undefined);
      return { ok: true };
    } catch (err) {
      return authError(reply, err);
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!(await d.limiters.auth.take(`auth:${req.ip}`)))
      return reply.code(429).send({ error: 'rate_limited' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const id = await login(db, str(b['email']), str(b['password'], 200));
      if (await d.security.twoFactorEnabled(id)) {
        await startTwoFactor(reply, d.security, id, secure);
        return { needs2fa: true };
      }
      setSession(reply, await newSession(req, id));
      return { ok: true };
    } catch (err) {
      return authError(reply, err);
    }
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const t = req.cookies[SESSION_COOKIE];
    if (t) await revokeSession(db, t);
    void reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const [balance, accepted, safety] = await Promise.all([
      playerBalanceCents(db, acc.accountId),
      acceptedTermsVersion(db, acc.accountId),
      db.query<{ verified: boolean; tfa: boolean }>(
        'SELECT email_verified_at IS NOT NULL AS verified, totp_enabled_at IS NOT NULL AS tfa FROM accounts WHERE id = $1',
        [acc.accountId.toString()],
      ),
    ]);
    const prog = await accountProgress(db, acc.accountId);
    return {
      ...prog,
      emailVerified: safety.rows[0]?.verified === true,
      twoFactor: safety.rows[0]?.tfa === true,
      accountId: acc.accountId.toString(),
      displayName: acc.displayName,
      balanceCents: balance.toString(),
      termsAcceptedVersion: accepted,
      termsCurrentVersion: terms.version,
      needsTermsAcceptance: accepted !== terms.version,
    };
  });

  // ------------------------------------------------------------ wallet
  app.get('/api/wallet/deposit', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    if (!(await d.limiters.depositAddr.take(`dep:${acc.accountId.toString()}`))) {
      return reply.code(429).send({ error: 'rate_limited' });
    }
    const info = await d.deposits.getOrCreateAddress(acc.accountId);
    const label = encodeURIComponent('Snake Arena');
    const message = encodeURIComponent('Deposit to your Snake Arena balance');
    return {
      address: info.address,
      cluster: config.SOLANA_CLUSTER,
      minDepositLamports: info.minDepositLamports.toString(),
      minDepositDisplay: formatSol(info.minDepositLamports),
      // Solana Pay transfer request: no amount, the player chooses in their wallet.
      solanaPayUri: `solana:${info.address}?label=${label}&message=${message}`,
    };
  });

  app.get('/api/wallet/deposits', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const r = await db.query<{
      signature: string;
      amount_lamports: bigint;
      status: string;
      usd_cents: bigint | null;
      detected_at: Date;
    }>(
      `SELECT signature, amount_lamports, status, usd_cents, detected_at FROM deposits
        WHERE account_id = $1 ORDER BY detected_at DESC LIMIT 50`,
      [acc.accountId.toString()],
    );
    return r.rows.map((x) => ({
      signature: x.signature,
      amount: formatSol(lamports(x.amount_lamports)),
      status: x.status,
      usdCents: x.usd_cents?.toString() ?? null,
      at: x.detected_at.toISOString(),
    }));
  });

  app.post('/api/wallet/withdraw', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    if (!(await d.limiters.withdraw.take(`wd:${acc.accountId.toString()}`))) {
      return reply.code(429).send({ error: 'rate_limited' });
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const amount = str(b['amountCents'], 15);
    if (!/^[1-9][0-9]{0,12}$/.test(amount))
      return reply.code(400).send({ error: 'invalid_amount' });
    const clientKey = str(b['clientKey'], 64);
    // Two-factor: with 2FA on, every withdrawal needs a fresh code; without it, large ones are
    // refused. A retry of a withdrawal already made (same client key) is answered as before.
    if (
      config.WITHDRAW_SECURITY_HOLDS &&
      !(await d.withdrawals.existing(acc.accountId, clientKey))
    ) {
      if (await d.security.twoFactorEnabled(acc.accountId)) {
        const code = str(b['code'], 20);
        if (!code) return reply.code(400).send({ error: 'code_required' });
        if (!(await d.security.checkTotp(acc.accountId, code)))
          return reply.code(400).send({ error: 'bad_code' });
      } else if (BigInt(amount) > config.WITHDRAW_2FA_ABOVE_CENTS) {
        return reply.code(400).send({ error: 'two_factor_required' });
      }
    }
    const res = await d.withdrawals.request(
      acc.accountId,
      {
        amountCents: BigInt(amount),
        toAddress: str(b['toAddress'], 60),
        clientKey,
      },
      req.ip,
    );
    if (!res.ok)
      return reply.code(res.error === 'price_stale' ? 503 : 400).send({ error: res.error });
    return res;
  });

  app.get('/api/wallet/withdrawals', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    return d.withdrawals.history(acc.accountId);
  });

  // ------------------------------------------------------ google sign-in
  app.get('/api/auth/providers', async () => ({ google: d.google !== undefined }));
  app.get('/api/lobby', async () => ({ discordUrl: config.DISCORD_URL ?? null }));

  // ------------------------------------------------------- profiles and friends
  app.get('/api/players/:name', async (req, reply) => {
    const name = str((req.params as Record<string, unknown>)['name'], 40);
    const p = await publicProfile(db, name);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    return p;
  });

  app.get('/api/friends', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const l = await listFriends(db, acc.accountId);
    const online = app.isOnline ?? (() => false);
    return {
      friends: l.friends.map((f) => ({ name: f.name, online: online(f.accountId) })),
      incoming: l.incoming,
      outgoing: l.outgoing,
    };
  });

  app.post('/api/friends/request', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    if (!(await d.limiters.auth.take(`fr:${acc.accountId.toString()}`))) {
      return reply.code(429).send({ error: 'rate_limited' });
    }
    const name = str(((req.body ?? {}) as Record<string, unknown>)['name'], 40);
    const result = await requestFriend(db, acc.accountId, name);
    const ok = result === 'requested' || result === 'accepted';
    return reply.code(ok ? 200 : 400).send(ok ? { result } : { error: result });
  });

  app.post('/api/friends/accept', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const name = str(((req.body ?? {}) as Record<string, unknown>)['name'], 40);
    if (!(await acceptFriend(db, acc.accountId, name))) {
      return reply.code(400).send({ error: 'no_request' });
    }
    return { ok: true };
  });

  app.post('/api/friends/remove', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const name = str(((req.body ?? {}) as Record<string, unknown>)['name'], 40);
    await removeFriend(db, acc.accountId, name);
    return { ok: true };
  });

  // ------------------------------------------------------- direct messages
  const nameParam = (req: FastifyRequest): string =>
    str((req.params as Record<string, unknown>)['name'], 40);

  app.get('/api/dms', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    return { conversations: await conversations(db, acc.accountId) };
  });

  app.get('/api/dms/unread', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    return { unread: await unreadCount(db, acc.accountId) };
  });

  app.get('/api/dms/:name', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const beforeRaw = str((req.query as Record<string, unknown>)['before'], 20);
    const before = /^[0-9]{1,18}$/.test(beforeRaw) ? BigInt(beforeRaw) : undefined;
    const t = await thread(db, acc.accountId, nameParam(req), before);
    if (!t) return reply.code(404).send({ error: 'not_found' });
    return t;
  });

  app.post('/api/dms/:name', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    if (d.limiters.dm && !(await d.limiters.dm.take(`dm:${acc.accountId.toString()}`))) {
      return reply.code(429).send({ error: 'rate_limited' });
    }
    const body = str(((req.body ?? {}) as Record<string, unknown>)['body'], 2000);
    const r = await sendMessage(db, acc.accountId, nameParam(req), body);
    if (!r.ok) return reply.code(400).send({ error: r.error });
    app.notify?.(r.recipientId, { t: 'dm', from: acc.displayName });
    return { id: r.id };
  });

  app.post('/api/dms/:name/read', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    await markRead(db, acc.accountId, nameParam(req));
    return { ok: true };
  });

  app.post('/api/block', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const name = str(((req.body ?? {}) as Record<string, unknown>)['name'], 40);
    if (!(await block(db, acc.accountId, name)))
      return reply.code(400).send({ error: 'not_found' });
    return { ok: true };
  });

  app.post('/api/unblock', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    await unblock(
      db,
      acc.accountId,
      str(((req.body ?? {}) as Record<string, unknown>)['name'], 40),
    );
    return { ok: true };
  });

  app.post('/api/report', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    if (!(await d.limiters.auth.take(`rep:${acc.accountId.toString()}`))) {
      return reply.code(429).send({ error: 'rate_limited' });
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const mid = str(b['messageId'], 20);
    const ok = await report(
      db,
      acc.accountId,
      str(b['name'], 40),
      str(b['reason'], 300),
      /^[0-9]{1,18}$/.test(mid) ? BigInt(mid) : undefined,
    );
    if (!ok) return reply.code(400).send({ error: 'invalid' });
    return { ok: true };
  });

  // Total paid out to players (net cash-outs, after the fee), all time. Public, cached 30 s.
  let globalStats: { at: number; body: { playerWinningsCents: string; players: number } } | null =
    null;
  app.get('/api/stats/global', async () => {
    if (globalStats && Date.now() - globalStats.at < 30_000) return globalStats.body;
    const r = await db.query<{ net: bigint; players: bigint }>(
      `SELECT
         (SELECT COALESCE(sum((memo->>'net')::NUMERIC), 0) FROM journal_entries WHERE kind = 'cashout')::NUMERIC(30,0) AS net,
         (SELECT count(*) FROM accounts WHERE status = 'active')::INT8 AS players`,
    );
    const row = r.rows[0];
    const body = {
      playerWinningsCents: (row?.net ?? 0n).toString(),
      players: Number(row?.players ?? 0n),
    };
    globalStats = { at: Date.now(), body };
    return body;
  });

  if (d.google) {
    const g = d.google;
    const short = {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure,
      path: '/api/auth/google',
      signed: true,
      maxAge: 600,
    };
    app.get('/api/auth/google/start', async (_req, reply) => {
      const state = randomBytes(16).toString('base64url');
      const { verifier, challenge } = pkcePair();
      void reply.setCookie('g_oauth', JSON.stringify({ state, verifier }), short);
      return reply.redirect(authorizeUrl(g.cfg, state, challenge));
    });
    app.get('/api/auth/google/callback', async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      const raw = req.cookies['g_oauth'];
      const unsigned = raw ? req.unsignCookie(raw) : null;
      void reply.clearCookie('g_oauth', { path: '/api/auth/google' });
      if (!unsigned?.valid || !unsigned.value || !q['code'] || !q['state'])
        return reply.redirect('/?auth=failed');
      const saved = JSON.parse(unsigned.value) as { state: string; verifier: string };
      if (saved.state !== q['state']) return reply.redirect('/?auth=failed');
      let ident: GoogleIdentity;
      try {
        ident = await g.exchange(q['code'], saved.verifier);
      } catch (err) {
        d.log.warn({ err: (err as Error).message }, 'google sign-in failed');
        return reply.redirect('/?auth=failed');
      }
      try {
        const existing = await findGoogleAccount(db, ident.sub, ident.email);
        if (existing !== null) {
          if (await d.security.twoFactorEnabled(existing)) {
            await startTwoFactor(reply, d.security, existing, secure);
            return reply.redirect('/?auth=2fa');
          }
          setSession(reply, await newSession(req, existing));
          return reply.redirect('/');
        }
      } catch (err) {
        if (err instanceof AuthError) return reply.redirect('/?auth=unavailable');
        throw err;
      }
      void reply.setCookie('g_pending', JSON.stringify(ident), { ...short, maxAge: 900 });
      return reply.redirect('/?complete=google');
    });
    const pending = (req: FastifyRequest): GoogleIdentity | null => {
      const raw = req.cookies['g_pending'];
      const u = raw ? req.unsignCookie(raw) : null;
      return u?.valid && u.value ? (JSON.parse(u.value) as GoogleIdentity) : null;
    };
    app.get('/api/auth/google/pending', async (req, reply) => {
      const p = pending(req);
      if (!p) return reply.code(404).send({ error: 'none' });
      return { email: p.email, name: p.name.slice(0, 16) };
    });
    app.post('/api/auth/google/complete', async (req, reply) => {
      const p = pending(req);
      if (!p)
        return reply
          .code(400)
          .send({ error: 'expired', message: 'Sign-in expired. Try Google again.' });
      const b = (req.body ?? {}) as Record<string, unknown>;
      try {
        const id = await signupWithGoogle(db, terms, p, {
          displayName: str(b['displayName'], 40),
          ageConfirmed: b['ageConfirmed'] === true,
          termsAccepted: b['termsAccepted'] === true,
          termsVersion: typeof b['termsVersion'] === 'number' ? b['termsVersion'] : -1,
          termsHash: str(b['termsHash'], 100),
          ip: req.ip,
          userAgent: req.headers['user-agent'] ?? null,
        });
        void reply.clearCookie('g_pending', { path: '/api/auth/google' });
        setSession(reply, await newSession(req, id));
        return { ok: true };
      } catch (err) {
        return authError(reply, err);
      }
    });
  }

  app.post('/api/me/name', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    try {
      await setDisplayName(
        db,
        acc.accountId,
        str(((req.body ?? {}) as Record<string, unknown>)['displayName'], 40),
      );
      return { ok: true };
    } catch (err) {
      return authError(reply, err);
    }
  });

  // -------------------------------------------------------- leaderboard
  app.get('/api/leaderboard', async (req) => {
    const period = (req.query as Record<string, unknown>)['period'] === 'week' ? 'week' : 'all';
    return d.leaderboard.get(period);
  });

  app.post('/api/me/settings', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b['showOnLeaderboard'] === 'boolean') {
      await setLeaderboardVisibility(db, acc.accountId, b['showOnLeaderboard']);
    }
    return { ok: true };
  });

  // ---------------------------------------------------------- cosmetics
  app.get('/api/cosmetics', async (req) => {
    const owned = req.account ? await ownedSkins(db, req.account.accountId) : [];
    const equipped = req.account ? await equippedSkin(db, req.account.accountId) : DEFAULT_SKIN;
    return {
      skins: SKINS.map((s) => ({
        id: s.id,
        wireId: s.wireId,
        name: s.name,
        priceCents: s.priceCents.toString(),
        unlockLevel: s.unlockLevel ?? null,
        owned: owned.includes(s.id),
      })),
      equipped,
    };
  });

  app.post('/api/cosmetics/buy', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const res = await buySkin(db, acc.accountId, str(body['skinId'], 40), d.log);
    if (!res.ok) return reply.code(400).send({ error: res.error });
    return res;
  });

  app.post('/api/cosmetics/equip', async (req, reply) => {
    const acc = requireAccount(req, reply);
    if (!acc) return reply;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!(await equipSkin(db, acc.accountId, str(body['skinId'], 40)))) {
      return reply.code(400).send({ error: 'not_owned' });
    }
    return { ok: true };
  });

  // Public: live payout feed with transaction hashes.
  app.get('/api/payouts', async () => d.withdrawals.payoutFeed());

  // ---------------------------------------------------- provider webhook
  app.post('/webhooks/helius', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const secret = config.HELIUS_WEBHOOK_SECRET;
    const auth = req.headers.authorization ?? '';
    if (!secret || !secretEquals(auth, secret))
      return reply.code(401).send({ error: 'unauthorized' });
    const sigs = extractSignatures(req.body);
    await d.deposits.enqueueSignatures(sigs);
    return { queued: sigs.length };
  });

  // ------------------------------------------- account safety and status
  registerSecurityApi(app, {
    config,
    db,
    security: d.security,
    limiter: d.limiters.auth,
    secure,
    sessionCookie: SESSION_COOKIE,
    setSession,
    requireAccount,
  });
  registerStatusApi(app, { db, ...d.status });

  // --------------------------------------------------- public trust surface
  app.get('/api/reserves', async () => d.custody.reserves());
  // null until the operator is configured, so pages show nothing rather than a placeholder.
  app.get('/api/trust', async () => ({
    company: config.COMPANY_NAME === COMPANY_NAME_UNSET ? null : config.COMPANY_NAME,
    address: config.COMPANY_ADDRESS === COMPANY_ADDRESS_UNSET ? null : config.COMPANY_ADDRESS,
    hotWalletAddress: d.custody.hotAddress,
    cluster: config.SOLANA_CLUSTER,
    termsVersion: terms.version,
  }));
}
