/**
 * Fixed-timestep scheduler. Physics advances in whole ticks only; wall-clock
 * time decides *how many* ticks to run, never the size of one. If the process
 * stalls, it catches up by at most MAX_CATCHUP ticks and drops the rest
 * (logged), so a long GC pause cannot fast-forward the arena.
 */
import { TICK_MS } from '@arena/shared';

const MAX_CATCHUP = 5;

export interface TickStats {
  ticks: number;
  p50: number;
  p99: number;
  max: number;
  dropped: number;
}

export class TickHistogram {
  private samples: number[] = [];
  private dropped = 0;
  private ticks = 0;

  record(ms: number): void {
    this.samples.push(ms);
    this.ticks++;
  }

  drop(n: number): void {
    this.dropped += n;
  }

  /** Returns stats for the window and resets it. */
  flush(): TickStats {
    const s = this.samples.sort((a, b) => a - b);
    const q = (p: number): number =>
      s.length === 0 ? 0 : (s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0);
    const out = {
      ticks: this.ticks,
      p50: q(0.5),
      p99: q(0.99),
      max: s[s.length - 1] ?? 0,
      dropped: this.dropped,
    };
    this.samples = [];
    this.dropped = 0;
    this.ticks = 0;
    return out;
  }
}

export class FixedLoop {
  private timer: NodeJS.Timeout | null = null;
  private next = 0;
  readonly histogram = new TickHistogram();
  lastTickMs = 0;

  constructor(
    private readonly tick: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  start(): void {
    if (this.timer) return;
    this.next = this.now();
    this.schedule();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  private schedule(): void {
    const delay = Math.max(0, this.next - this.now());
    this.timer = setTimeout(() => this.run(), delay);
  }

  private run(): void {
    const now = this.now();
    let steps = 0;
    while (this.next <= now && steps < MAX_CATCHUP) {
      const t0 = this.now();
      this.tick();
      this.lastTickMs = this.now() - t0;
      this.histogram.record(this.lastTickMs);
      this.next += TICK_MS;
      steps++;
    }
    if (this.next <= now) {
      // Too far behind: drop the backlog rather than fast-forwarding physics.
      const behind = Math.floor((now - this.next) / TICK_MS) + 1;
      this.histogram.drop(behind);
      this.next += behind * TICK_MS;
    }
    if (this.timer) this.schedule();
  }
}
