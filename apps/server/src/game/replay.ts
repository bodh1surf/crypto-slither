/**
 * Replay log: NDJSON of every applied input and every chance seed, per arena,
 * one file per UTC hour. With the master seed this is enough to re-run the
 * arena deterministically. Files older than the retention window are deleted.
 * Moves to durable storage when Postgres arrives (see DECISIONS.md).
 */
import {
  createWriteStream,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  type WriteStream,
} from 'node:fs';
import { join } from 'node:path';

export interface ReplaySink {
  write(rec: Record<string, unknown>): void;
  flush(): Promise<void>;
}

export const nullReplay: ReplaySink = { write: () => {}, flush: async () => {} };

export class FileReplay implements ReplaySink {
  private stream: WriteStream | null = null;
  private hourKey = '';
  private buffer: string[] = [];

  constructor(
    private readonly dir: string,
    private readonly arenaId: string,
    private readonly retentionDays: number,
  ) {
    mkdirSync(dir, { recursive: true });
    this.prune();
  }

  write(rec: Record<string, unknown>): void {
    this.buffer.push(
      JSON.stringify(rec, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    );
    if (this.buffer.length >= 200) this.drain();
  }

  private drain(): void {
    if (this.buffer.length === 0) return;
    const now = new Date();
    const hk = now.toISOString().slice(0, 13).replace(/[:T]/g, '-');
    if (hk !== this.hourKey || !this.stream) {
      this.stream?.end();
      this.hourKey = hk;
      this.stream = createWriteStream(join(this.dir, `${this.arenaId}-${hk}.ndjson`), {
        flags: 'a',
      });
      this.prune();
    }
    this.stream.write(this.buffer.join('\n') + '\n');
    this.buffer = [];
  }

  async flush(): Promise<void> {
    this.drain();
    const s = this.stream;
    this.stream = null;
    if (s) await new Promise<void>((resolve) => s.end(resolve));
  }

  private prune(): void {
    const cutoff = Date.now() - this.retentionDays * 86_400_000;
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith('.ndjson')) continue;
      const p = join(this.dir, f);
      try {
        if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
      } catch {
        // already gone
      }
    }
  }
}
