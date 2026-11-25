import { randomUUID } from 'node:crypto';
import pino, { type Logger } from 'pino';

export type { Logger };

export function createLogger(level: string, enabled = true): Logger {
  return pino({ level, enabled, base: { svc: 'arena' } });
}

/** Correlation id for any operation that must be traceable end to end (settlements, deposits, withdrawals). */
export function newCorrelationId(): string {
  return randomUUID();
}
