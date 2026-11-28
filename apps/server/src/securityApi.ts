/**
 * Routes for account safety: email links (verify, reset, address confirmation),
 * the 2FA sign-in step, the signed-in security settings, and the withdrawal
 * address book. Registered from registerApi, which owns sessions and CSRF.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AccountSecurity } from './auth/security.js';
import { createSession, type SessionAccount } from './auth/accounts.js';
import type { Config } from './config.js';
import type { Db } from './db/db.js';
import type { RateLimiter } from './net/rateLimit.js';

export const MFA_COOKIE = 'mfa';

export interface SecurityApiDeps {
  config: Config;
  db: Db;
  security: AccountSecurity;
  limiter: RateLimiter;
  secure: boolean;
  sessionCookie: string;
  setSession: (reply: FastifyReply, token: string) => void;
  requireAccount: (req: FastifyRequest, reply: FastifyReply) => SessionAccount | null;
}

const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '');
const body = (req: FastifyRequest): Record<string, unknown> =>
  (req.body ?? {}) as Record<string, unknown>;

/** Password (or Google) accepted and 2FA is on: hand out the short-lived ticket instead of a session. */
export async function startTwoFactor(
  reply: FastifyReply,
  security: AccountSecurity,
  accountId: bigint,
  secure: boolean,
): Promise<void> {
  void reply.setCookie(MFA_COOKIE, await security.createChallenge(accountId), {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/api/auth',
    maxAge: 300,
  });
}

export function registerSecurityApi(app: FastifyInstance, d: SecurityApiDeps): void {
  const { security, config, db } = d;
  const limited = async (key: string, reply: FastifyReply): Promise<boolean> => {
    if (await d.limiter.take(key)) return false;
    void reply.code(429).send({ error: 'rate_limited' });
    return true;
  };

  // ------------------------------------------------------- emailed links
  app.post('/api/auth/verify', async (req, reply) => {
    if (await limited(`verify:${req.ip}`, reply)) return reply;
    if (!(await security.verifyEmail(str(body(req)['token'], 120))))
      return reply.code(400).send({ error: 'invalid_link' });
    return { ok: true };
  });

  // The same answer whether or not the email is registered.
  app.post('/api/auth/reset/request', async (req, reply) => {
    if (await limited(`reset:${req.ip}`, reply)) return reply;
    await security.requestReset(str(body(req)['email'], 254));
    return { ok: true };
  });

  app.post('/api/auth/reset', async (req, reply) => {
    if (await limited(`reset:${req.ip}`, reply)) return reply;
    const b = body(req);
    const r = await security.resetPassword(str(b['token'], 120), str(b['password'], 200));
    if (r === 'invalid') return reply.code(400).send({ error: 'invalid_link' });
    if (r === 'weak_password') return reply.code(400).send({ error: 'weak_password' });
    void reply.clearCookie(d.sessionCookie, { path: '/' });
    return { ok: true, frozenHours: security.config.freezeHours };
  });

  // Confirming a withdrawal address needs only the emailed link (it may be opened on a phone).
  app.post('/api/wallet/addresses/confirm', async (req, reply) => {
    if (await limited(`addr:${req.ip}`, reply)) return reply;
    const b = body(req);
    const token = str(b['token'], 120);
    if (b['preview'] === true) {
      const address = await security.addressForToken(token);
      if (!address) return reply.code(400).send({ error: 'invalid_link' });
      return { address };
    }
    const r = await security.confirmAddress(token);
    if (!r) return reply.code(400).send({ error: 'invalid_link' });
    return r;
  });

  // ------------------------------------------------------ sign-in, step 2
  app.post('/api/auth/2fa', async (req, reply) => {
    if (await limited(`2fa:${req.ip}`, reply)) return reply;
    const r = await security.completeChallenge(req.cookies[MFA_COOKIE], str(body(req)['code'], 40));
    if (!r.ok) {
      if (r.error === 'expired') void reply.clearCookie(MFA_COOKIE, { path: '/api/auth' });
      return reply.code(400).send({ error: r.error });
    }
    void reply.clearCookie(MFA_COOKIE, { path: '/api/auth' });
    d.setSession(
      reply,
      await createSession(
        db,
        r.accountId,
        req.ip,
        config.SESSION_TTL_DAYS,
        req.headers['user-agent'] ?? null,
      ),
    );
    return { ok: true };
  });

  // ---------------------------------------------------- security settings
  app.get('/api/security', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    const s = await security.summary(acc.accountId, req.cookies[d.sessionCookie]);
    if (!s) return reply.code(404).send({ error: 'not_found' });
    return {
      ...s,
      securityHolds: config.WITHDRAW_SECURITY_HOLDS,
      twoFactorAboveCents: config.WITHDRAW_2FA_ABOVE_CENTS.toString(),
      freezeHours: security.config.freezeHours,
    };
  });

  app.post('/api/security/verify/resend', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    return { result: await security.sendVerification(acc.accountId) };
  });

  app.post('/api/security/password', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    if (await limited(`pw:${acc.accountId.toString()}`, reply)) return reply;
    const b = body(req);
    const r = await security.changePassword(
      acc.accountId,
      str(b['current'], 200),
      str(b['next'], 200),
      req.cookies[d.sessionCookie],
    );
    if (r !== 'ok') return reply.code(400).send({ error: r });
    return { ok: true };
  });

  app.post('/api/security/2fa/setup', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    const r = await security.beginTotp(acc.accountId);
    if (!r) return reply.code(400).send({ error: 'already_on' });
    return r;
  });

  app.post('/api/security/2fa/enable', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    if (await limited(`2fa:${acc.accountId.toString()}`, reply)) return reply;
    const codes = await security.enableTotp(acc.accountId, str(body(req)['code'], 20));
    if (!codes) return reply.code(400).send({ error: 'bad_code' });
    return { recoveryCodes: codes };
  });

  app.post('/api/security/2fa/disable', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    if (await limited(`2fa:${acc.accountId.toString()}`, reply)) return reply;
    if (!(await security.disableTotp(acc.accountId, str(body(req)['code'], 40))))
      return reply.code(400).send({ error: 'bad_code' });
    return { ok: true, frozenHours: security.config.freezeHours };
  });

  app.post('/api/security/sessions/revoke-others', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    return {
      revoked: await security.revokeOtherSessions(acc.accountId, req.cookies[d.sessionCookie]),
    };
  });

  // ------------------------------------------------------- address book
  app.get('/api/wallet/addresses', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    return {
      addresses: await security.addresses(acc.accountId),
      holdHours: security.config.addressHoldHours,
    };
  });

  app.post('/api/wallet/addresses', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    if (await limited(`addr:${acc.accountId.toString()}`, reply)) return reply;
    const b = body(req);
    const r = await security.addAddress(
      acc.accountId,
      str(b['address'], 60).trim(),
      str(b['label'], 40),
    );
    if (!r.ok) return reply.code(400).send({ error: r.error });
    return r;
  });

  app.post('/api/wallet/addresses/remove', async (req, reply) => {
    const acc = d.requireAccount(req, reply);
    if (!acc) return reply;
    await security.removeAddress(acc.accountId, str(body(req)['address'], 60).trim());
    return { ok: true };
  });
}
