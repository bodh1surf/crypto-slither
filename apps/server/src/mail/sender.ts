/**
 * Checks on the MAIL_FROM sender, shared by the config guard and `pnpm mail:test`.
 * Accepts "Name <addr@domain>", a bare address, and values a host left wrapped in quotes.
 */

/** The lowercased domain of a sender, or null when there is no address in it. */
export function senderDomain(from: string): string | null {
  const v = from
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
  const addr = /<([^<>]+)>\s*$/.exec(v)?.[1] ?? v;
  const at = addr.lastIndexOf('@');
  if (at < 1) return null;
  const domain = addr
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? domain : null;
}

/** example.com / .org / .net (and their subdomains) are reserved placeholders: no provider sends from them. */
export function isPlaceholderSender(from: string): boolean {
  const d = senderDomain(from);
  return d === null || /(^|\.)example\.(com|org|net)$/.test(d);
}

/** Resend's shared test sender: it only delivers to the Resend account's own address. */
export function isResendTestSender(from: string): boolean {
  return senderDomain(from) === 'resend.dev';
}
