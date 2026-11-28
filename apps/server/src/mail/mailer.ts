/**
 * Outgoing email: verification links, password resets, withdrawal address
 * confirmations and security alerts.
 *
 * Providers (MAIL_PROVIDER):
 *   - log      (default) writes the message, links included, to the server log. Development only.
 *   - resend   https://resend.com, one HTTPS call with MAIL_API_KEY.
 *   - postmark https://postmarkapp.com, one HTTPS call with MAIL_API_KEY.
 * Which provider to use is the owner's choice; switching is an env change.
 * Sending never throws into a request: failures are logged and the caller carries on.
 */
import type { Logger } from '../logger.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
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

type Fetch = typeof fetch;

/** Resend or Postmark over HTTPS. No SDK: one JSON POST each. */
export class HttpMailer implements Mailer {
  constructor(
    private readonly provider: 'resend' | 'postmark',
    private readonly apiKey: string,
    private readonly from: string,
    private readonly log: Logger,
    private readonly doFetch: Fetch = fetch,
  ) {}

  async send(m: Mail): Promise<void> {
    const req =
      this.provider === 'resend'
        ? {
            url: 'https://api.resend.com/emails',
            headers: { authorization: `Bearer ${this.apiKey}` },
            body: { from: this.from, to: [m.to], subject: m.subject, text: m.text, html: m.html },
          }
        : {
            url: 'https://api.postmarkapp.com/email',
            headers: { 'x-postmark-server-token': this.apiKey, accept: 'application/json' },
            body: {
              From: this.from,
              To: m.to,
              Subject: m.subject,
              TextBody: m.text,
              HtmlBody: m.html,
              MessageStream: 'outbound',
            },
          };
    const res = await this.doFetch(req.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...req.headers },
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // The provider's error text, never the message body (it holds a one-time link).
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(`${this.provider} rejected the email: ${res.status} ${detail}`);
    }
    this.log.info({ provider: this.provider, subject: m.subject }, 'email sent');
  }
}

export function createMailer(
  c: {
    MAIL_PROVIDER: 'log' | 'resend' | 'postmark';
    MAIL_API_KEY?: string | undefined;
    MAIL_FROM: string;
  },
  log: Logger,
): Mailer {
  if (c.MAIL_PROVIDER === 'log') return new LogMailer(log);
  if (!c.MAIL_API_KEY) throw new Error(`MAIL_PROVIDER=${c.MAIL_PROVIDER} requires MAIL_API_KEY`);
  return new HttpMailer(c.MAIL_PROVIDER, c.MAIL_API_KEY, c.MAIL_FROM, log);
}
