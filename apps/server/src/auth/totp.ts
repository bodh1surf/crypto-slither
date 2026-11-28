/**
 * Two-factor codes (TOTP, RFC 6238: HMAC-SHA1, 30-second steps, 6 digits), the
 * format every authenticator app reads, plus sealing the secret at rest.
 * Built on node:crypto only.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP. */
export function hotp(key: Buffer, counter: bigint, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter);
  const h = createHmac('sha1', key).update(msg).digest();
  const off = (h[h.length - 1] as number) & 0xf;
  const bin =
    (((h[off] as number) & 0x7f) << 24) |
    ((h[off + 1] as number) << 16) |
    ((h[off + 2] as number) << 8) |
    (h[off + 3] as number);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (nowMs: number): bigint => BigInt(Math.floor(nowMs / 1000 / STEP_SECONDS));

/**
 * The step a code matches, allowing one step of clock drift either way, or null.
 * Steps at or before `lastStep` are refused, so a code cannot be replayed.
 */
export function matchTotp(
  key: Buffer,
  code: string,
  nowMs: number,
  lastStep: bigint | null,
): bigint | null {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const now = stepAt(nowMs);
  for (const s of [now, now - 1n, now + 1n]) {
    if (lastStep !== null && s <= lastStep) continue;
    if (hotp(key, s) === code) return s;
  }
  return null;
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** The otpauth:// link an authenticator app scans from the QR code. */
export function otpauthUri(issuer: string, account: string, secret: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}

/** AES-256-GCM. Output: v1.<iv>.<tag>.<ciphertext>, base64url. */
export function seal(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct]
    .map((x) => (typeof x === 'string' ? x : x.toString('base64url')))
    .join('.');
}

export function unseal(key: Buffer, sealed: string): string {
  const [v, iv, tag, ct] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('unknown sealed format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

/** Ten one-time recovery codes like "k4m2q-8w3zt" (no 0/1/l/o to avoid misreading). */
export function newRecoveryCodes(n = 10): string[] {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from({ length: n }, () => {
    const b = randomBytes(10);
    const s = [...b].map((x) => alphabet[x % alphabet.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

export const normalizeRecovery = (code: string): string =>
  code.toLowerCase().replace(/[^a-z0-9]/g, '');
