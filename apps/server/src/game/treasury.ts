/**
 * The arena's link to the ledger.
 *
 * The tick loop is synchronous and must never wait on the database, so value
 * leaving the arena (cashouts, server-fault refunds, expired gold) is:
 *   1. appended to a local journal file and fsync'd BEFORE the arena applies it,
 *   2. posted to the ledger asynchronously, retried until it succeeds,
 *   3. replayed from the journal on boot (every event has an idempotency key,
 *      so replaying an already-posted event is a no-op).
 *
 * Stakes go the other way: the arena only spawns a paid snake after the stake
 * has been moved from the player's balance into `liability:in_play` in a
 * committed transaction.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { EntryRejectReason, UsdCents } from '@arena/shared';
import { acceptedTermsVersion } from '../auth/accounts.js';
import { tx, type Db } from '../db/db.js';
import { L, playerBalanceCents, postEntry, type PostingInput } from '../ledger/ledger.js';
import type { AlertSink } from '../alerts.js';
import type { Logger } from '../logger.js';

export type SettlementEvent =
  | {
      kind: 'cashout';
      key: string;
      correlationId: string;
      accountId: string;
      gross: string;
      rake: string;
      net: string;
      tick: number;
      snakeId: number;
    }
  | {
      kind: 'fault_refund';
      key: string;
      correlationId: string;
      accountId: string;
      amount: string;
      tick: number;
      snakeId: number;
    }
  | {
      kind: 'orb_expired';
      key: string;
      correlationId: string;
      amount: string;
      tick: number;
      /** The orbs that expired, so a crash restore never brings them back. */
      orbIds?: number[];
    };

/** Where an event sits in a process's journal: set by the treasury when it is journaled. */
export interface JournalStamp {
  /** One id per server process. */
  run?: string;
  /** 1, 2, 3, ... within the run. */
  seq?: number;
}

export type JournaledEvent = SettlementEvent & JournalStamp;

export type EntryResult = { ok: true; entryKey: string } | { ok: false; reason: EntryRejectReason };

export interface Treasury {
  /** Move the stake from the player's balance into play. */
  enter(accountId: bigint, stake: UsdCents, correlationId: string): Promise<EntryResult>;
  /** Durably record value leaving the arena. Synchronous: returns once journaled. */
  record(ev: SettlementEvent): void;
  /** Value recorded but not yet confirmed in the ledger. */
  pendingTotal(): bigint;
  flush(): Promise<void>;
  /** This process's journal position: saved with arena state so a restore knows what came after. */
  position(): { run: string; seq: number };
  /** Events replayed at boot from the previous process's journal. */
  previous(): readonly JournaledEvent[];
  /** How long the oldest journaled-but-unposted event has waited, or null if none. */
  oldestPendingMs(): number | null;
}

/**
 * Alert on settlements stuck in a treasury queue. The in-play reconciliation counts
 * queued value on the game side, so it cannot see a queue that never drains.
 */
export function alertUnposted(
  treasuries: Iterable<[string, Treasury]>,
  alerts: AlertSink,
  maxAgeMs: number,
): void {
  for (const [id, t] of treasuries) {
    const age = t.oldestPendingMs();
    if (age !== null && age > maxAgeMs) {
      alerts.raise('settlement_unposted', id, { ageMs: age, pendingCents: t.pendingTotal() });
    }
  }
}

/** Play-value arenas (no database): stakes are free, nothing is posted. */
export const playTreasury: Treasury = {
  enter: () => Promise.resolve({ ok: true, entryKey: 'play' }),
  record: () => {},
  pendingTotal: () => 0n,
  flush: () => Promise.resolve(),
  position: () => ({ run: 'play', seq: 0 }),
  previous: () => [],
  oldestPendingMs: () => null,
};

export function settlementPostings(ev: SettlementEvent): PostingInput[] {
  switch (ev.kind) {
    case 'cashout': {
      const gross = BigInt(ev.gross);
      const rake = BigInt(ev.rake);
      const net = BigInt(ev.net);
      if (gross !== rake + net) throw new Error(`cashout ${ev.key} does not add up`);
      const out: PostingInput[] = [
        { code: L.inPlay, currency: 'USD', amount: gross },
        { code: L.player(BigInt(ev.accountId)), currency: 'USD', amount: -net },
      ];
      if (rake > 0n) out.push({ code: L.rake, currency: 'USD', amount: -rake });
      return out;
    }
    case 'fault_refund': {
      const amt = BigInt(ev.amount);
      return [
        { code: L.inPlay, currency: 'USD', amount: amt },
        { code: L.player(BigInt(ev.accountId)), currency: 'USD', amount: -amt },
      ];
    }
    case 'orb_expired': {
      const amt = BigInt(ev.amount);
      return [
        { code: L.inPlay, currency: 'USD', amount: amt },
        { code: L.expiredGold, currency: 'USD', amount: -amt },
      ];
    }
  }
}

function eventAmount(ev: SettlementEvent): bigint {
  return ev.kind === 'cashout' ? BigInt(ev.gross) : BigInt(ev.amount);
}

export class LedgerTreasury implements Treasury {
  private readonly queue: SettlementEvent[] = [];
  /** When each queued event was journaled (parallel to `queue`). */
  private readonly queuedAt: number[] = [];
  private fd: number;
  private draining: Promise<void> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly runId = randomUUID();
  private seq = 0;
  private replayed: JournaledEvent[] = [];

  constructor(
    private readonly db: Db,
    private readonly journalPath: string,
    private readonly termsVersion: number,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(dirname(journalPath), { recursive: true });
    this.fd = openSync(journalPath, 'a');
  }

  /** Replay a journal left by a previous process (crash or clean exit). Call once at boot. */
  async recover(): Promise<number> {
    if (!existsSync(this.journalPath)) return 0;
    const lines = readFileSync(this.journalPath, 'utf8').split('\n').filter(Boolean);
    let n = 0;
    const replayed: JournaledEvent[] = [];
    for (const line of lines) {
      const ev = JSON.parse(line) as JournaledEvent;
      await this.post(ev);
      replayed.push(ev);
      n++;
    }
    this.replayed = replayed;
    // Everything in the old journal is now in the ledger; start a fresh one.
    closeSync(this.fd);
    if (lines.length > 0) renameSync(this.journalPath, `${this.journalPath}.${Date.now()}.done`);
    this.fd = openSync(this.journalPath, 'a');
    if (n) this.log.warn({ events: n }, 'money journal replayed');
    return n;
  }

  async enter(accountId: bigint, stake: UsdCents, correlationId: string): Promise<EntryResult> {
    const entryKey = `stake:${correlationId}`;
    try {
      return await tx(this.db, async (t) => {
        const acc = await t.query<{ status: string }>('SELECT status FROM accounts WHERE id = $1', [
          accountId.toString(),
        ]);
        if (acc.rows[0]?.status !== 'active')
          return { ok: false, reason: 'account_unavailable' } as const;
        if ((await acceptedTermsVersion(t, accountId)) !== this.termsVersion)
          return { ok: false, reason: 'terms_required' } as const;
        if ((await playerBalanceCents(t, accountId)) < stake)
          return { ok: false, reason: 'insufficient_balance' } as const;
        await postEntry(t, {
          kind: 'stake',
          correlationId,
          idempotencyKey: entryKey,
          memo: { accountId, stake },
          postings: [
            { code: L.player(accountId), currency: 'USD', amount: stake },
            { code: L.inPlay, currency: 'USD', amount: -stake },
          ],
        });
        return { ok: true, entryKey } as const;
      });
    } catch (err) {
      this.log.error({ err, correlationId, accountId: accountId.toString() }, 'stake entry failed');
      return { ok: false, reason: 'unavailable' };
    }
  }

  record(event: SettlementEvent): void {
    settlementPostings(event); // validate before journaling
    const ev: JournaledEvent = { ...event, run: this.runId, seq: ++this.seq };
    writeSync(this.fd, `${JSON.stringify(ev)}\n`);
    fsyncSync(this.fd);
    this.queue.push(ev);
    this.queuedAt.push(this.now());
    this.log.info(
      {
        correlationId: ev.correlationId,
        key: ev.key,
        kind: ev.kind,
        amount: eventAmount(ev).toString(),
      },
      'settlement journaled',
    );
    void this.drain();
  }

  pendingTotal(): bigint {
    return this.queue.reduce((s, e) => s + eventAmount(e), 0n);
  }

  position(): { run: string; seq: number } {
    return { run: this.runId, seq: this.seq };
  }

  previous(): readonly JournaledEvent[] {
    return this.replayed;
  }

  oldestPendingMs(): number | null {
    const at = this.queuedAt[0];
    return at === undefined ? null : this.now() - at;
  }

  private async post(ev: SettlementEvent): Promise<void> {
    await tx(this.db, (t) =>
      postEntry(t, {
        kind: ev.kind,
        correlationId: ev.correlationId,
        idempotencyKey: ev.key,
        memo: ev,
        postings: settlementPostings(ev),
      }),
    );
  }

  private drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      try {
        while (this.queue.length > 0) {
          const ev = this.queue[0] as SettlementEvent;
          try {
            await this.post(ev);
            this.queue.shift();
            this.queuedAt.shift();
            this.log.info({ correlationId: ev.correlationId, key: ev.key }, 'settlement posted');
          } catch (err) {
            this.log.error(
              { err, correlationId: ev.correlationId, key: ev.key },
              'settlement post failed; will retry',
            );
            this.retryTimer ??= setTimeout(() => {
              this.retryTimer = null;
              void this.drain();
            }, 2000);
            return;
          }
        }
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  /** Post everything queued (used by graceful shutdown). Retries for up to `ms`. */
  async flush(ms = 10_000): Promise<void> {
    const until = Date.now() + ms;
    while (this.queue.length > 0 && Date.now() < until) {
      await this.drain();
      if (this.queue.length > 0) await new Promise((r) => setTimeout(r, 250));
    }
    if (this.queue.length > 0) {
      this.log.error(
        { pending: this.queue.length },
        'settlements still unposted at shutdown; they stay in the journal for replay on boot',
      );
    }
  }
}
