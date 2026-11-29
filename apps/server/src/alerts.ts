/**
 * Operational alerts: drain, failed settlement, reserves below 0.9, stuck
 * deposits, book/chain mismatch. Always logged at error level; also POSTed
 * to ALERT_WEBHOOK_URL (e.g. a Discord/Slack incoming webhook) when set.
 * Repeated alerts with the same key are throttled.
 */
import type { Logger } from './logger.js';

export type AlertKind =
  | 'reserves_low'
  | 'hot_over_cap'
  | 'hot_drain'
  | 'transfer_failed'
  | 'deposit_stuck'
  | 'deposit_unrecorded'
  | 'book_chain_mismatch'
  | 'helius_registration_failed'
  | 'below_minimum_deposit'
  | 'hot_insufficient'
  | 'book_game_mismatch'
  | 'suspicious_play'
  | 'settlement_unposted'
  | 'leaderboard_review'
  | 'email_failed';

export interface AlertSink {
  raise(kind: AlertKind, key: string, details: Record<string, unknown>): void;
}

export class LogAlertSink implements AlertSink {
  private readonly last = new Map<string, number>();
  readonly raised: { kind: AlertKind; key: string; details: Record<string, unknown> }[] = [];

  constructor(
    private readonly log: Logger,
    private readonly webhookUrl?: string,
    private readonly throttleMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  raise(kind: AlertKind, key: string, details: Record<string, unknown>): void {
    const k = `${kind}:${key}`;
    const t = this.now();
    const prev = this.last.get(k);
    if (prev !== undefined && t - prev < this.throttleMs) return;
    this.last.set(k, t);
    this.raised.push({ kind, key, details });
    const safe = JSON.parse(
      JSON.stringify(details, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    ) as Record<string, unknown>;
    this.log.error({ alert: kind, key, ...safe }, `ALERT ${kind}`);
    if (this.webhookUrl) {
      void fetch(this.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content: `ALERT ${kind} (${key}): ${JSON.stringify(safe).slice(0, 1500)}`,
        }),
        signal: AbortSignal.timeout(5000),
      }).catch((err: unknown) =>
        this.log.warn({ err: (err as Error).message }, 'alert webhook failed'),
      );
    }
  }
}
