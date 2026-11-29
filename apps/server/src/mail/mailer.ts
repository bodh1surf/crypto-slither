/**
 * Outgoing email: verification links, password resets, withdrawal address
 * confirmations and security alerts.
 *
 * Providers (MAIL_PROVIDER):
 *   - log      (default) writes the message, links included, to the server log. Development only.
 *   - resend   https://resend.com (the owner's choice), one HTTPS call per email.
 *   - postmark https://postmarkapp.com, one HTTPS call per email (kept as a fallback).
 *
 * Resend rules followed here (resend.com/docs, checked 28 Nov 2026):
 *   - Every request carries a User-Agent; without one Resend answers 403.
 *   - Each email gets one Idempotency-Key, reused on every retry, so a retry after a
 *     timeout can never send the same email twice (keys are kept for 24 hours).
 *   - Retried: 429 rate_limit_exceeded (after retry-after, if 10 s or less), any 5xx,
 *     409 concurrent_idempotent_requests and network errors. Never retried: quota 429s
 *     (daily/monthly; Resend does not queue them) and other 4xx (the request or account
 *     must be fixed).
 *   - Postmark has no idempotency key, so only answers that mean "not accepted" (429, 503)
 *     are retried there; a timeout or a 502/504 may hide a delivered email.
 * Sending never throws into a request: callers fire and forget, failures are logged,
 * and a final failure raises an operational alert (throttled).
 */
import { randomUUID } from 'node:crypto';
import type { AlertSink } from '../alerts.js';
import type { Logger } from '../logger.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** What kind of email ("verify", "reset"…): a Resend tag, so the dashboard can filter. */
  kind?: string;
}

export interface Mailer {
  send(m: Mail): Promise<void>;
}

/** Development: the message (and its links) goes to the log instead of an inbox. */
export class LogMailer implements Mailer {
  constructor(private readonly log: Logger) {}
  async send(m: Mail): Promise<void> {
    this.log.info({ to: m.to, subject: m.subject, text: m.text }, 'email (log provider, not sent)');
  }
}

/** Tests: keeps every message in memory. */
export class MemoryMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(m: Mail): Promise<void> {
    this.sent.push(m);
  }
  /** The most recent message to `to`. */
  last(to: string): Mail | undefined {
    return [...this.sent].reverse().find((m) => m.to.toLowerCase() === to.toLowerCase());
  }
}

export const USER_AGENT = 'snake-arena-server/1.0';
const ATTEMPTS = 3;
/** Wait this long before retry n (1-based) when the provider gives no retry-after. */
const BACKOFF_MS = [0, 1000, 4000];
/** A retry-after longer than this is not worth holding a send open for. */
const MAX_RETRY_AFTER_MS = 10_000;

export interface HttpMailerOptions {
  provider: 'resend' | 'postmark';
  apiKey: string;
  from: string;
  replyTo?: string | undefined;
  log: Logger;
  alerts?: AlertSink | undefined;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

type Outcome = { retry: false; why: string } | { retry: true; waitMs: number | null; why: string };

/** Resend tag values: ASCII letters, digits, "_" and "-" only, up to 256 characters. */
const tagValue = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256);

/** Resend or Postmark over HTTPS. No SDK: one JSON POST per email, with careful retries. */
export class HttpMailer implements Mailer {
  private readonly doFetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: HttpMailerOptions) {
    this.doFetch = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private request(
    m: Mail,
    key: string,
  ): { url: string; headers: Record<string, string>; body: unknown } {
    const { provider, apiKey, from, replyTo } = this.o;
    if (provider === 'resend') {
      return {
        url: 'https://api.resend.com/emails',
        headers: { authorization: `Bearer ${apiKey}`, 'idempotency-key': key },
        body: {
          from,
          to: [m.to],
          subject: m.subject,
          text: m.text,
          html: m.html,
          ...(replyTo ? { reply_to: replyTo } : {}),
          ...(m.kind ? { tags: [{ name: 'kind', value: tagValue(m.kind) }] } : {}),
        },
      };
    }
    return {
      url: 'https://api.postmarkapp.com/email',
      headers: { 'x-postmark-server-token': apiKey, accept: 'application/json' },
      body: {
        From: from,
        To: m.to,
        Subject: m.subject,
        TextBody: m.text,
        HtmlBody: m.html,
        MessageStream: 'outbound',
        ...(replyTo ? { ReplyTo: replyTo } : {}),
        ...(m.kind ? { Tag: m.kind.slice(0, 1000) } : {}),
      },
    };
  }

  /** Whether a failed response is worth another try, per the provider's documented errors. */
  private judge(status: number, detail: string, retryAfter: string | null): Outcome {
    const why = `${status} ${detail}`.trim();
    if (status === 429) {
      // Quota limits are not lifted by waiting a few seconds (the daily one resets at midnight UTC).
      if (/quota/i.test(detail)) return { retry: false, why };
      // retry-after is whole or decimal seconds; anything else (or empty) means "use the backoff".
      const raw = retryAfter?.trim() ?? '';
      const waitMs = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) * 1000 : null;
      if (waitMs !== null && waitMs > MAX_RETRY_AFTER_MS) return { retry: false, why };
      return { retry: true, waitMs, why };
    }
    if (status >= 500) {
      // Resend's idempotency key makes any 5xx retry safe. Postmark has none: a 502/504 from a
      // gateway may hide an email that was delivered, so only 503 (not accepted) is retried.
      if (this.o.provider === 'resend' || status === 503) return { retry: true, waitMs: null, why };
      return { retry: false, why };
    }
    // Another request with the same key is still in flight: safe to ask again shortly.
    if (status === 409 && /concurrent_idempotent/i.test(detail))
      return { retry: true, waitMs: null, why };
    return { retry: false, why };
  }

  async send(m: Mail): Promise<void> {
    const { provider, log } = this.o;
    // One key for this email, reused on every retry: Resend sends it at most once.
    const req = this.request(m, randomUUID());
    let last = '';
    /** What kind of failure (HTTP status or "network"): one alert per kind, so a bad recipient can't hide an outage. */
    let failure = 'network';
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      let res: Response;
      try {
        res = await this.doFetch(req.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT, ...req.headers },
          body: JSON.stringify(req.body),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        last = (err as Error).message;
        failure = 'network';
        // A timeout may still have been delivered. Only Resend's idempotency key makes a
        // retry safe; Postmark has none, so it is not retried.
        if (provider === 'resend' && attempt < ATTEMPTS) {
          await this.sleep(BACKOFF_MS[attempt] ?? 4000);
          continue;
        }
        break;
      }
      if (res.ok) {
        log.info({ provider, kind: m.kind, attempt }, 'email sent');
        return;
      }
      // The provider's error text only, never the message body (it holds a one-time link).
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      const v = this.judge(res.status, detail, res.headers.get('retry-after'));
      last = v.why;
      failure = String(res.status);
      if (!v.retry || attempt === ATTEMPTS) break;
      log.warn(
        { provider, kind: m.kind, attempt, status: res.status },
        'email send failed, retrying',
      );
      await this.sleep(v.waitMs ?? BACKOFF_MS[attempt] ?? 4000);
    }
    // Throttled per provider and failure kind: a quota or key problem means every email is failing.
    this.o.alerts?.raise('email_failed', `${provider}:${failure}`, {
      kind: m.kind ?? 'other',
      error: last,
    });
    throw new Error(`${provider} did not send the email: ${last}`);
  }
}

export function createMailer(
  c: {
    MAIL_PROVIDER: 'log' | 'resend' | 'postmark';
    MAIL_API_KEY?: string | undefined;
    MAIL_FROM: string;
    MAIL_REPLY_TO?: string | undefined;
  },
  log: Logger,
  alerts?: AlertSink,
): Mailer {
  if (c.MAIL_PROVIDER === 'log') return new LogMailer(log);
  if (!c.MAIL_API_KEY) throw new Error(`MAIL_PROVIDER=${c.MAIL_PROVIDER} requires MAIL_API_KEY`);
  return new HttpMailer({
    provider: c.MAIL_PROVIDER,
    apiKey: c.MAIL_API_KEY,
    from: c.MAIL_FROM,
    replyTo: c.MAIL_REPLY_TO,
    log,
    alerts,
  });
}
