/**
 * Account safety: email verification, password reset and change, two-factor
 * sign-in (TOTP plus one-time recovery codes), the withdrawal address book
 * with its hold, and the session list.
 *
 * Rules:
 *   - Emailed links are single-use, expire, and only their sha256 is stored.
 *     They travel in the URL fragment (#verify=...), so they never reach server
 *     logs or Referer headers.
 *   - Asking for a password reset answers the same whether or not the email exists.
 *   - A password change or reset, or turning 2FA off, pauses withdrawals for
 *     SECURITY_FREEZE_HOURS and emails the owner.
 *   - A TOTP code is accepted once: the last used 30 s step is stored.
 *   - Sending email never blocks or fails a request (it is fire-and-forget and logged).
 */
import { randomBytes } from 'node:crypto';
import { tx, type Db, type Queryable } from '../db/db.js';
import type { Logger } from '../logger.js';
import type { Mail, Mailer } from '../mail/mailer.js';
import { mail } from '../mail/templates.js';
import { hashPassword, passwordOk, sha256, verifyPassword } from './accounts.js';
import {
  base32Decode,
  matchTotp,
  newRecoveryCodes,
  newTotpSecret,
  normalizeRecovery,
  otpauthUri,
  seal,
  unseal,
} from './totp.js';

export interface SecurityConfig {
  /** Public origin used in emailed links, e.g. https://play.example.com. */
  baseUrl: string;
  addressHoldHours: number;
  freezeHours: number;
  /** 32 bytes: seals TOTP secrets at rest. */
  totpKey: Buffer;
  issuer: string;
  maxAddresses: number;
}

type Purpose = 'verify' | 'reset' | 'address';
const TTL_MINUTES: Record<Purpose, number> = { verify: 48 * 60, reset: 30, address: 48 * 60 };
/** Emails of each kind per account per hour (stops the site being used to spam an inbox). */
const PER_HOUR: Record<Purpose, number> = { verify: 3, reset: 3, address: 5 };
const CHALLENGE_MINUTES = 5;
const CHALLENGE_ATTEMPTS = 5;

interface AccountRow {
  id: bigint;
  email: string;
  display_name: string;
  password_hash: string;
  status: string;
  email_verified_at: Date | null;
  totp_secret_enc: string | null;
  totp_pending_enc: string | null;
  totp_enabled_at: Date | null;
  totp_last_step: string | null;
  withdrawals_frozen_until: Date | null;
}

export type AddressStatus = 'pending_email' | 'on_hold' | 'ready';
export interface SavedAddress {
  address: string;
  label: string | null;
  status: AddressStatus;
  addedAt: string;
  usableAfter: string;
}

export type AddAddressResult =
  | { ok: true; usableAfter: string; resent: boolean }
  | {
      ok: false;
      error: 'invalid_address' | 'own_address' | 'already_saved' | 'address_limit' | 'rate_limited';
    };

/** "203.0.113.42" -> "203.0.113.x"; IPv6 keeps the first three groups. */
export function maskIp(ip: string): string {
  if (ip.includes('.')) return ip.replace(/\.\d+$/, '.x');
  return `${ip.split(':').slice(0, 3).join(':')}:…`;
}

export class AccountSecurity {
  constructor(
    private readonly d: {
      db: Db;
      mailer: Mailer;
      log: Logger;
      cfg: SecurityConfig;
      isValidAddress: (address: string) => boolean;
      isOwnAddress: (address: string) => Promise<boolean>;
    },
  ) {}

  get config(): SecurityConfig {
    return this.d.cfg;
  }

  // ------------------------------------------------------------ helpers
  private send(m: Mail): void {
    void this.d.mailer
      .send(m)
      .catch((err: unknown) =>
        this.d.log.warn({ err: (err as Error).message, subject: m.subject }, 'email not sent'),
      );
  }

  private link(kind: string, token: string): string {
    return `${this.d.cfg.baseUrl.replace(/\/$/, '')}/#${kind}=${token}`;
  }

  private async account(q: Queryable, id: bigint): Promise<AccountRow | undefined> {
    const r = await q.query<AccountRow>(
      `SELECT id, email, display_name, password_hash, status, email_verified_at, totp_secret_enc,
              totp_pending_enc, totp_enabled_at, totp_last_step::TEXT, withdrawals_frozen_until
         FROM accounts WHERE id = $1`,
      [id.toString()],
    );
    return r.rows[0];
  }

  private freezeSql(param: string): string {
    return `withdrawals_frozen_until = GREATEST(COALESCE(withdrawals_frozen_until, now()), now() + (${param} || ' hours')::interval)`;
  }

  /** A new single-use emailed token, or null when this account hit the hourly cap. */
  private async issue(
    q: Queryable,
    accountId: bigint,
    purpose: Purpose,
    subject: string | null,
  ): Promise<string | null> {
    const recent = await q.query<{ n: number }>(
      `SELECT count(*)::INT AS n FROM email_tokens
        WHERE account_id = $1 AND purpose = $2 AND created_at > now() - interval '1 hour'`,
      [accountId.toString(), purpose],
    );
    if ((recent.rows[0]?.n ?? 0) >= PER_HOUR[purpose]) return null;
    const token = randomBytes(32).toString('base64url');
    await q.query(
      `INSERT INTO email_tokens (token_hash, account_id, purpose, subject, expires_at)
       VALUES ($1, $2, $3, $4, now() + ($5 || ' minutes')::interval)`,
      [sha256(token), accountId.toString(), purpose, subject, String(TTL_MINUTES[purpose])],
    );
    return token;
  }

  private async consume(
    q: Queryable,
    token: string,
    purpose: Purpose,
  ): Promise<{ accountId: bigint; subject: string | null } | null> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
    const r = await q.query<{ account_id: bigint; subject: string | null }>(
      `UPDATE email_tokens SET used_at = now()
        WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
        RETURNING account_id, subject`,
      [sha256(token), purpose],
    );
    const row = r.rows[0];
    return row ? { accountId: row.account_id, subject: row.subject } : null;
  }

  private async peek(token: string, purpose: Purpose): Promise<{ subject: string | null } | null> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
    const r = await this.d.db.query<{ subject: string | null }>(
      `SELECT subject FROM email_tokens
        WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()`,
      [sha256(token), purpose],
    );
    return r.rows[0] ?? null;
  }

  // ------------------------------------------------------ email verification
  async sendVerification(accountId: bigint): Promise<'sent' | 'already' | 'rate_limited'> {
    const a = await this.account(this.d.db, accountId);
    if (!a || a.email_verified_at) return 'already';
    const token = await this.issue(this.d.db, accountId, 'verify', null);
    if (!token) return 'rate_limited';
    this.send(mail.verify(a.email, a.display_name, this.link('verify', token)));
    return 'sent';
  }

  async verifyEmail(token: string): Promise<boolean> {
    const t = await this.consume(this.d.db, token, 'verify');
    if (!t) return false;
    await this.d.db.query(
      'UPDATE accounts SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1',
      [t.accountId.toString()],
    );
    return true;
  }

  // ------------------------------------------------------- password reset
  /** Always resolves the same way, so the response never reveals whether an email is registered. */
  async requestReset(email: string): Promise<void> {
    const r = await this.d.db.query<{ id: bigint; email: string; status: string }>(
      'SELECT id, email, status FROM accounts WHERE lower(email) = lower($1)',
      [email.trim().slice(0, 254)],
    );
    const row = r.rows[0];
    if (!row || row.status !== 'active') return;
    const token = await this.issue(this.d.db, row.id, 'reset', null);
    if (!token) return;
    this.send(mail.reset(row.email, this.link('reset', token), this.d.cfg.freezeHours));
  }

  /** Sets the password, signs out every device, confirms the email, and pauses withdrawals. */
  async resetPassword(token: string, next: string): Promise<'ok' | 'invalid' | 'weak_password'> {
    if (!passwordOk(next)) return 'weak_password'; // checked before the link is used up
    const hash = await hashPassword(next);
    const email = await tx(
      this.d.db,
      async (t) => {
        const tk = await this.consume(t, token, 'reset');
        if (!tk) return null;
        const id = tk.accountId.toString();
        const r = await t.query<{ email: string }>(
          `UPDATE accounts SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()),
                  ${this.freezeSql('$3')}
            WHERE id = $1 RETURNING email`,
          [id, hash, String(this.d.cfg.freezeHours)],
        );
        await t.query(
          'UPDATE sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL',
          [id],
        );
        await t.query(
          `UPDATE email_tokens SET used_at = now() WHERE account_id = $1 AND purpose = 'reset' AND used_at IS NULL`,
          [id],
        );
        return r.rows[0]?.email ?? null;
      },
      'READ COMMITTED',
    );
    if (email === null) return 'invalid';
    this.send(mail.passwordChanged(email, this.d.cfg.freezeHours));
    return 'ok';
  }

  /** Signed-in change. Other devices are signed out; this one stays signed in. */
  async changePassword(
    accountId: bigint,
    current: string,
    next: string,
    keepToken: string | undefined,
  ): Promise<'ok' | 'bad_password' | 'weak_password' | 'no_password'> {
    const a = await this.account(this.d.db, accountId);
    // Google-only accounts set a first password through the emailed reset link.
    if (!a || a.password_hash === '') return 'no_password';
    if (!(await verifyPassword(a.password_hash, current))) return 'bad_password';
    if (!passwordOk(next)) return 'weak_password';
    const hash = await hashPassword(next);
    await tx(
      this.d.db,
      async (t) => {
        await t.query(
          `UPDATE accounts SET password_hash = $2, ${this.freezeSql('$3')} WHERE id = $1`,
          [accountId.toString(), hash, String(this.d.cfg.freezeHours)],
        );
        await t.query(
          `UPDATE sessions SET revoked_at = now()
            WHERE account_id = $1 AND revoked_at IS NULL AND token_hash <> $2`,
          [accountId.toString(), keepToken ? sha256(keepToken) : ''],
        );
      },
      'READ COMMITTED',
    );
    this.send(mail.passwordChanged(a.email, this.d.cfg.freezeHours));
    return 'ok';
  }

  // ------------------------------------------------------------------ 2FA
  async twoFactorEnabled(accountId: bigint): Promise<boolean> {
    const r = await this.d.db.query<{ on: boolean }>(
      'SELECT totp_enabled_at IS NOT NULL AS on FROM accounts WHERE id = $1',
      [accountId.toString()],
    );
    return r.rows[0]?.on === true;
  }

  /** Start setup: a fresh secret, kept sealed as "pending" until a first code proves the app has it. */
  async beginTotp(accountId: bigint): Promise<{ secret: string; uri: string } | null> {
    const a = await this.account(this.d.db, accountId);
    if (!a || a.totp_enabled_at) return null;
    const secret = newTotpSecret();
    await this.d.db.query('UPDATE accounts SET totp_pending_enc = $2 WHERE id = $1', [
      accountId.toString(),
      seal(this.d.cfg.totpKey, secret),
    ]);
    return { secret, uri: otpauthUri(this.d.cfg.issuer, a.display_name, secret) };
  }

  /** Finish setup with a code from the app. Returns the one-time recovery codes (shown once). */
  async enableTotp(accountId: bigint, code: string): Promise<string[] | null> {
    const a = await this.account(this.d.db, accountId);
    if (!a || a.totp_enabled_at || !a.totp_pending_enc) return null;
    const key = base32Decode(unseal(this.d.cfg.totpKey, a.totp_pending_enc));
    const step = matchTotp(key, code.replace(/\s/g, ''), Date.now(), null);
    if (step === null) return null;
    const codes = newRecoveryCodes();
    const done = await tx(
      this.d.db,
      async (t) => {
        const r = await t.query(
          `UPDATE accounts SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL,
                  totp_enabled_at = now(), totp_last_step = $2
            WHERE id = $1 AND totp_enabled_at IS NULL AND totp_pending_enc = $3`,
          [accountId.toString(), step.toString(), a.totp_pending_enc],
        );
        if (r.rowCount !== 1) return false;
        await t.query('DELETE FROM recovery_codes WHERE account_id = $1', [accountId.toString()]);
        for (const c of codes) {
          await t.query('INSERT INTO recovery_codes (account_id, code_hash) VALUES ($1, $2)', [
            accountId.toString(),
            this.recoveryHash(accountId, c),
          ]);
        }
        return true;
      },
      'READ COMMITTED',
    );
    if (!done) return null;
    this.send(mail.twoFactorOn(a.email));
    return codes;
  }

  private recoveryHash(accountId: bigint, code: string): string {
    return sha256(`${accountId.toString()}:${normalizeRecovery(code)}`);
  }

  /** A 6-digit code from the app. Each code works once (replays are refused). */
  async checkTotp(accountId: bigint, code: string): Promise<boolean> {
    const a = await this.account(this.d.db, accountId);
    if (!a?.totp_secret_enc) return false;
    const key = base32Decode(unseal(this.d.cfg.totpKey, a.totp_secret_enc));
    const last = a.totp_last_step === null ? null : BigInt(a.totp_last_step);
    const step = matchTotp(key, code.replace(/\s/g, ''), Date.now(), last);
    if (step === null) return false;
    const r = await this.d.db.query(
      `UPDATE accounts SET totp_last_step = $2
        WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)`,
      [accountId.toString(), step.toString()],
    );
    return r.rowCount === 1;
  }

  /** A code from the app, or (for sign-in and turning 2FA off) a one-time recovery code. */
  async checkSecondFactor(accountId: bigint, code: string): Promise<boolean> {
    const c = code.trim().slice(0, 40);
    if (/^[0-9\s]{6,8}$/.test(c)) return this.checkTotp(accountId, c);
    if (normalizeRecovery(c).length !== 10) return false;
    const r = await this.d.db.query(
      `UPDATE recovery_codes SET used_at = now()
        WHERE account_id = $1 AND code_hash = $2 AND used_at IS NULL`,
      [accountId.toString(), this.recoveryHash(accountId, c)],
    );
    return r.rowCount === 1;
  }

  async disableTotp(accountId: bigint, code: string): Promise<boolean> {
    const a = await this.account(this.d.db, accountId);
    if (!a?.totp_enabled_at) return false;
    if (!(await this.checkSecondFactor(accountId, code))) return false;
    await tx(
      this.d.db,
      async (t) => {
        await t.query(
          `UPDATE accounts SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled_at = NULL,
                  totp_last_step = NULL, ${this.freezeSql('$2')}
            WHERE id = $1`,
          [accountId.toString(), String(this.d.cfg.freezeHours)],
        );
        await t.query('DELETE FROM recovery_codes WHERE account_id = $1', [accountId.toString()]);
      },
      'READ COMMITTED',
    );
    this.send(mail.twoFactorOff(a.email, this.d.cfg.freezeHours));
    return true;
  }

  // ------------------------------------------------- sign-in with 2FA on
  /** Password (or Google) accepted: a 5-minute ticket that a second factor turns into a session. */
  async createChallenge(accountId: bigint): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.d.db.query(
      `INSERT INTO login_challenges (token_hash, account_id, expires_at)
       VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
      [sha256(token), accountId.toString(), String(CHALLENGE_MINUTES)],
    );
    return token;
  }

  async completeChallenge(
    ticket: string | undefined,
    code: string,
  ): Promise<{ ok: true; accountId: bigint } | { ok: false; error: 'expired' | 'bad_code' }> {
    if (!ticket || ticket.length > 100) return { ok: false, error: 'expired' };
    const r = await this.d.db.query<{ account_id: bigint }>(
      `UPDATE login_challenges c SET attempts = attempts + 1
         FROM accounts a
        WHERE c.token_hash = $1 AND c.used_at IS NULL AND c.expires_at > now()
          AND c.attempts < $2 AND a.id = c.account_id AND a.status = 'active'
        RETURNING c.account_id`,
      [sha256(ticket), CHALLENGE_ATTEMPTS],
    );
    const row = r.rows[0];
    if (!row) return { ok: false, error: 'expired' };
    if (!(await this.checkSecondFactor(row.account_id, code)))
      return { ok: false, error: 'bad_code' };
    const used = await this.d.db.query(
      'UPDATE login_challenges SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL',
      [sha256(ticket)],
    );
    if (used.rowCount !== 1) return { ok: false, error: 'expired' };
    return { ok: true, accountId: row.account_id };
  }

  // ------------------------------------------------ withdrawal addresses
  async addresses(accountId: bigint): Promise<SavedAddress[]> {
    const r = await this.d.db.query<{
      address: string;
      label: string | null;
      created_at: Date;
      confirmed_at: Date | null;
      usable_after: Date;
      ready: boolean;
    }>(
      `SELECT address, label, created_at, confirmed_at, usable_after, usable_after <= now() AS ready
         FROM withdrawal_addresses WHERE account_id = $1 AND removed_at IS NULL ORDER BY created_at`,
      [accountId.toString()],
    );
    return r.rows.map((x) => ({
      address: x.address,
      label: x.label,
      status: x.confirmed_at === null ? 'pending_email' : x.ready ? 'ready' : 'on_hold',
      addedAt: x.created_at.toISOString(),
      usableAfter: x.usable_after.toISOString(),
    }));
  }

  /**
   * Save a new address: it needs the emailed confirmation, and can only be used once the
   * hold has passed. Adding an address that is still waiting for its email resends the email.
   */
  async addAddress(accountId: bigint, address: string, label: string): Promise<AddAddressResult> {
    if (!this.d.isValidAddress(address)) return { ok: false, error: 'invalid_address' };
    if (await this.d.isOwnAddress(address)) return { ok: false, error: 'own_address' };
    const a = await this.account(this.d.db, accountId);
    if (!a) return { ok: false, error: 'invalid_address' };
    const result = await tx(
      this.d.db,
      async (t): Promise<AddAddressResult & { token?: string }> => {
        const existing = await t.query<{ confirmed_at: Date | null; usable_after: Date }>(
          `SELECT confirmed_at, usable_after FROM withdrawal_addresses
            WHERE account_id = $1 AND address = $2 AND removed_at IS NULL`,
          [accountId.toString(), address],
        );
        const prior = existing.rows[0];
        if (prior?.confirmed_at) return { ok: false, error: 'already_saved' };
        if (!prior) {
          const n = await t.query<{ n: number }>(
            'SELECT count(*)::INT AS n FROM withdrawal_addresses WHERE account_id = $1 AND removed_at IS NULL',
            [accountId.toString()],
          );
          if ((n.rows[0]?.n ?? 0) >= this.d.cfg.maxAddresses)
            return { ok: false, error: 'address_limit' };
        }
        const token = await this.issue(t, accountId, 'address', address);
        if (!token) return { ok: false, error: 'rate_limited' };
        let usableAfter = prior?.usable_after;
        if (!prior) {
          const ins = await t.query<{ usable_after: Date }>(
            `INSERT INTO withdrawal_addresses (account_id, address, label, usable_after)
             VALUES ($1, $2, $3, now() + ($4 || ' hours')::interval) RETURNING usable_after`,
            [
              accountId.toString(),
              address,
              label.trim().slice(0, 40) || null,
              String(this.d.cfg.addressHoldHours),
            ],
          );
          usableAfter = ins.rows[0]?.usable_after;
        }
        return {
          ok: true,
          usableAfter: (usableAfter ?? new Date()).toISOString(),
          resent: prior !== undefined,
          token,
        };
      },
      'READ COMMITTED',
    );
    // Sent after the commit, so the link always points at a saved address.
    if (result.ok && result.token) {
      this.send(
        mail.address(
          a.email,
          address,
          this.d.cfg.addressHoldHours,
          this.link('address', result.token),
        ),
      );
    }
    if (!result.ok) return result;
    return { ok: true, usableAfter: result.usableAfter, resent: result.resent };
  }

  /** What an emailed address link is about, without using it up (shown before the player confirms). */
  async addressForToken(token: string): Promise<string | null> {
    return (await this.peek(token, 'address'))?.subject ?? null;
  }

  async confirmAddress(token: string): Promise<{ address: string; usableAfter: string } | null> {
    return tx(
      this.d.db,
      async (t) => {
        const tk = await this.consume(t, token, 'address');
        if (!tk?.subject) return null;
        const r = await t.query<{ usable_after: Date }>(
          `UPDATE withdrawal_addresses SET confirmed_at = COALESCE(confirmed_at, now())
            WHERE account_id = $1 AND address = $2 AND removed_at IS NULL RETURNING usable_after`,
          [tk.accountId.toString(), tk.subject],
        );
        const row = r.rows[0];
        if (!row) return null; // removed since the email was sent
        // Clicking the link also proves the email belongs to the player.
        await t.query(
          'UPDATE accounts SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1',
          [tk.accountId.toString()],
        );
        return { address: tk.subject, usableAfter: row.usable_after.toISOString() };
      },
      'READ COMMITTED',
    );
  }

  async removeAddress(accountId: bigint, address: string): Promise<boolean> {
    const r = await this.d.db.query(
      `UPDATE withdrawal_addresses SET removed_at = now()
        WHERE account_id = $1 AND address = $2 AND removed_at IS NULL`,
      [accountId.toString(), address],
    );
    return (r.rowCount ?? 0) > 0;
  }

  // ------------------------------------------------------------- sessions
  async sessions(
    accountId: bigint,
    currentToken: string | undefined,
  ): Promise<
    { id: string; createdAt: string; ip: string; userAgent: string | null; current: boolean }[]
  > {
    const mine = currentToken ? sha256(currentToken) : '';
    const r = await this.d.db.query<{
      token_hash: string;
      created_at: Date;
      ip: string;
      user_agent: string | null;
    }>(
      `SELECT token_hash, created_at, host(ip) AS ip, user_agent FROM sessions
        WHERE account_id = $1 AND revoked_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC LIMIT 20`,
      [accountId.toString()],
    );
    return r.rows.map((s) => ({
      // A short, stable label; reveals nothing usable (it is a prefix of a hash of the token).
      id: s.token_hash.slice(0, 10),
      createdAt: s.created_at.toISOString(),
      ip: maskIp(s.ip),
      userAgent: s.user_agent,
      current: s.token_hash === mine,
    }));
  }

  async revokeOtherSessions(accountId: bigint, currentToken: string | undefined): Promise<number> {
    const r = await this.d.db.query(
      `UPDATE sessions SET revoked_at = now()
        WHERE account_id = $1 AND revoked_at IS NULL AND token_hash <> $2`,
      [accountId.toString(), currentToken ? sha256(currentToken) : ''],
    );
    return r.rowCount ?? 0;
  }

  // -------------------------------------------------------------- summary
  async summary(accountId: bigint, currentToken: string | undefined) {
    const a = await this.account(this.d.db, accountId);
    if (!a) return null;
    const left = await this.d.db.query<{ n: number }>(
      'SELECT count(*)::INT AS n FROM recovery_codes WHERE account_id = $1 AND used_at IS NULL',
      [accountId.toString()],
    );
    const frozen =
      a.withdrawals_frozen_until && a.withdrawals_frozen_until.getTime() > Date.now()
        ? a.withdrawals_frozen_until.toISOString()
        : null;
    return {
      email: a.email,
      emailVerified: a.email_verified_at !== null,
      hasPassword: a.password_hash !== '',
      twoFactor: a.totp_enabled_at !== null,
      recoveryCodesLeft: left.rows[0]?.n ?? 0,
      withdrawalsFrozenUntil: frozen,
      addressHoldHours: this.d.cfg.addressHoldHours,
      addresses: await this.addresses(accountId),
      sessions: await this.sessions(accountId, currentToken),
    };
  }
}
