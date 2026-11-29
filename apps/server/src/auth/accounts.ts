/**
 * Accounts and sessions.
 *
 * Signup requires: 18+ confirmation (timestamp + IP recorded) and acceptance
 * of the current Terms by checkbox (version, content hash, timestamp, IP).
 * No KYC. Passwords are argon2id. Session tokens are random; only their
 * sha256 is stored.
 */
import { createHash, randomBytes } from 'node:crypto';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { tx, type Db, type Queryable } from '../db/db.js';
import { ensurePlayerAccount } from '../ledger/ledger.js';
import type { TermsDoc } from './terms.js';

export class AuthError extends Error {
  constructor(
    readonly code:
      | 'invalid_email'
      | 'weak_password'
      | 'invalid_name'
      | 'age_not_confirmed'
      | 'terms_not_accepted'
      | 'terms_outdated'
      | 'email_taken'
      | 'name_taken'
      | 'bad_credentials'
      | 'account_unavailable',
    message: string,
  ) {
    super(message);
  }
}

const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
export const hashPassword = (pw: string): Promise<string> => argonHash(pw, ARGON);
export const verifyPassword = (hash: string, pw: string): Promise<boolean> =>
  hash === '' ? Promise.resolve(false) : argonVerify(hash, pw).catch(() => false);
/** The one password rule, shared by signup, reset and change. */
export const passwordOk = (pw: string): boolean => pw.length >= 10 && pw.length <= 200;
// Verified against when the email is unknown, so timing does not reveal which emails exist.
let dummyHash: Promise<string> | null = null;

export interface SignupInput {
  email: string;
  password: string;
  displayName: string;
  ageConfirmed: boolean;
  termsAccepted: boolean;
  termsVersion: number;
  termsHash: string;
  ip: string;
  userAgent: string | null;
}

/** A unique-index violation on the display name (migration 008), as opposed to the email. */
const isNameTaken = (err: unknown): boolean =>
  (err as { code?: string; constraint?: string }).code === '23505' &&
  (err as { constraint?: string }).constraint === 'accounts_display_name_lower';
const NAME_TAKEN = 'That name is taken. Try another.';

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;

export async function signup(db: Db, terms: TermsDoc, s: SignupInput): Promise<bigint> {
  const email = s.email.trim();
  if (!EMAIL_RE.test(email)) throw new AuthError('invalid_email', 'Enter a valid email address.');
  if (!passwordOk(s.password)) {
    throw new AuthError('weak_password', 'Use at least 10 characters.');
  }
  const name = s.displayName.trim();
  if (name.length < 2 || name.length > 16 || /[\p{C}<>]/u.test(name)) {
    throw new AuthError('invalid_name', 'Name must be 2 to 16 characters.');
  }
  if (s.ageConfirmed !== true)
    throw new AuthError('age_not_confirmed', 'You must confirm you are 18 or over.');
  if (s.termsAccepted !== true)
    throw new AuthError('terms_not_accepted', 'You must accept the Terms.');
  if (s.termsVersion !== terms.version || s.termsHash !== terms.hash) {
    throw new AuthError(
      'terms_outdated',
      'The Terms have changed. Please review the current version.',
    );
  }
  const passwordHash = await argonHash(s.password, ARGON);
  try {
    return await tx(db, async (t) => {
      const r = await t.query<{ id: bigint }>(
        `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip)
         VALUES ($1, $2, $3, $4, now(), $4) RETURNING id`,
        [email, passwordHash, name, s.ip],
      );
      const id = (r.rows[0] as { id: bigint }).id;
      await recordTermsAcceptance(t, id, terms, s.ip, s.userAgent);
      await ensurePlayerAccount(t, id);
      return id;
    });
  } catch (err) {
    if (isNameTaken(err)) throw new AuthError('name_taken', NAME_TAKEN);
    if ((err as { code?: string }).code === '23505')
      throw new AuthError('email_taken', 'That email is already registered.');
    throw err;
  }
}

export async function recordTermsAcceptance(
  q: Queryable,
  accountId: bigint,
  terms: TermsDoc,
  ip: string,
  userAgent: string | null,
): Promise<void> {
  await q.query(
    `INSERT INTO terms_acceptances (account_id, version, content_hash, ip, user_agent) VALUES ($1, $2, $3, $4, $5)`,
    [accountId.toString(), terms.version, terms.hash, ip, userAgent?.slice(0, 400) ?? null],
  );
}

export async function acceptedTermsVersion(
  q: Queryable,
  accountId: bigint,
): Promise<number | null> {
  const r = await q.query<{ version: number }>(
    'SELECT max(version) AS version FROM terms_acceptances WHERE account_id = $1',
    [accountId.toString()],
  );
  return r.rows[0]?.version ?? null;
}

export async function login(db: Db, email: string, password: string): Promise<bigint> {
  const r = await db.query<{ id: bigint; password_hash: string; status: string }>(
    'SELECT id, password_hash, status FROM accounts WHERE lower(email) = lower($1)',
    [email.trim()],
  );
  const row = r.rows[0];
  if (!row) {
    dummyHash ??= argonHash('dummy-password-for-timing', ARGON);
    await argonVerify(await dummyHash, password).catch(() => false);
    throw new AuthError('bad_credentials', 'Email or password is incorrect.');
  }
  // Google-only accounts have no password and cannot sign in with one.
  if (row.password_hash === '' || !(await argonVerify(row.password_hash, password))) {
    throw new AuthError('bad_credentials', 'Email or password is incorrect.');
  }
  if (row.status !== 'active')
    throw new AuthError('account_unavailable', 'This account is not active.');
  return row.id;
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export async function createSession(
  db: Db,
  accountId: bigint,
  ip: string,
  ttlDays: number,
  userAgent: string | null = null,
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_hash, account_id, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + ($3 || ' days')::interval, $4, $5)`,
    [sha256(token), accountId.toString(), String(ttlDays), ip, userAgent?.slice(0, 300) ?? null],
  );
  return token;
}

export interface SessionAccount {
  accountId: bigint;
  displayName: string;
}

export async function resolveSession(
  q: Queryable,
  token: string | undefined,
): Promise<SessionAccount | null> {
  if (!token || token.length > 100) return null;
  const r = await q.query<{ account_id: bigint; display_name: string }>(
    `SELECT s.account_id, a.display_name FROM sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND a.status = 'active'`,
    [sha256(token)],
  );
  const row = r.rows[0];
  return row ? { accountId: row.account_id, displayName: row.display_name } : null;
}

export async function revokeSession(q: Queryable, token: string): Promise<void> {
  await q.query(
    'UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
    [sha256(token)],
  );
}

/** Existing account for a Google identity: by Google id, else by (verified) email, which links it. */
export async function findGoogleAccount(
  db: Db,
  sub: string,
  email: string,
): Promise<bigint | null> {
  const bySub = await db.query<{ id: bigint; status: string }>(
    'SELECT id, status FROM accounts WHERE google_sub = $1',
    [sub],
  );
  if (bySub.rows[0]) {
    if (bySub.rows[0].status !== 'active')
      throw new AuthError('account_unavailable', 'This account is not active.');
    return bySub.rows[0].id;
  }
  const byEmail = await db.query<{ id: bigint; status: string }>(
    // Google has verified the email, so linking also confirms it.
    `UPDATE accounts SET google_sub = $1, email_verified_at = COALESCE(email_verified_at, now())
      WHERE lower(email) = lower($2) AND google_sub IS NULL RETURNING id, status`,
    [sub, email],
  );
  const row = byEmail.rows[0];
  if (!row) return null;
  if (row.status !== 'active')
    throw new AuthError('account_unavailable', 'This account is not active.');
  return row.id;
}

/** New account from a verified Google identity, with the same 18+ and Terms evidence as email signup. */
export async function signupWithGoogle(
  db: Db,
  terms: TermsDoc,
  g: { sub: string; email: string },
  s: {
    displayName: string;
    ageConfirmed: boolean;
    termsAccepted: boolean;
    termsVersion: number;
    termsHash: string;
    ip: string;
    userAgent: string | null;
  },
): Promise<bigint> {
  const name = s.displayName.trim();
  if (name.length < 2 || name.length > 16 || /[\p{C}<>]/u.test(name)) {
    throw new AuthError('invalid_name', 'Name must be 2 to 16 characters.');
  }
  if (s.ageConfirmed !== true)
    throw new AuthError('age_not_confirmed', 'You must confirm you are 18 or over.');
  if (s.termsAccepted !== true)
    throw new AuthError('terms_not_accepted', 'You must accept the Terms.');
  if (s.termsVersion !== terms.version || s.termsHash !== terms.hash) {
    throw new AuthError(
      'terms_outdated',
      'The Terms have changed. Please review the current version.',
    );
  }
  try {
    return await tx(db, async (t) => {
      const r = await t.query<{ id: bigint }>(
        `INSERT INTO accounts (email, password_hash, display_name, created_ip, age_confirmed_at, age_confirmed_ip, google_sub, email_verified_at)
         VALUES ($1, '', $2, $3, now(), $3, $4, now()) RETURNING id`,
        [g.email, name, s.ip, g.sub],
      );
      const id = (r.rows[0] as { id: bigint }).id;
      await recordTermsAcceptance(t, id, terms, s.ip, s.userAgent);
      await ensurePlayerAccount(t, id);
      return id;
    });
  } catch (err) {
    if (isNameTaken(err)) throw new AuthError('name_taken', NAME_TAKEN);
    if ((err as { code?: string }).code === '23505')
      throw new AuthError('email_taken', 'That account already exists. Sign in instead.');
    throw err;
  }
}

/** Change the display name shown in game and on the leaderboard. */
export async function setDisplayName(
  db: Queryable,
  accountId: bigint,
  displayName: string,
): Promise<void> {
  const name = displayName.trim();
  if (name.length < 2 || name.length > 16 || /[\p{C}<>]/u.test(name)) {
    throw new AuthError('invalid_name', 'Name must be 2 to 16 characters.');
  }
  try {
    await db.query('UPDATE accounts SET display_name = $2 WHERE id = $1', [
      accountId.toString(),
      name,
    ]);
  } catch (err) {
    if (isNameTaken(err)) throw new AuthError('name_taken', NAME_TAKEN);
    throw err;
  }
}
