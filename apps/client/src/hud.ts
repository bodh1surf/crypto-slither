/**
 * In-game display: your value, rank and time alive (under the minimap), the
 * arena's top ten (right), and a kill feed (top centre). Everything shown comes
 * from the server; nothing here decides anything.
 */
import { cents, formatUsd, type ServerControl } from '@arena/shared';
import { t } from './copy/index.js';

type Top = Extract<ServerControl, { t: 'top' }>;
type Kill = Extract<ServerControl, { t: 'kill' }>;

const div = (className: string, text = ''): HTMLDivElement => {
  const d = document.createElement('div');
  d.className = className;
  d.textContent = text;
  return d;
};

export class Hud {
  private readonly root = div('hud');
  private readonly value = div('v gold');
  private readonly rank = div('v');
  private readonly alive = div('v');
  private readonly top = div('hud-card hud-top');
  private readonly feed = div('kill-feed');
  private lastValue = '';
  private lastAlive = '';

  constructor() {
    const stat = (label: string, v: HTMLDivElement): HTMLDivElement => {
      const s = div('stat');
      s.append(div('k', label), v);
      return s;
    };
    const stats = div('hud-card hud-stats');
    stats.append(
      stat(t('hudValue'), this.value),
      stat(t('hudRank'), this.rank),
      stat(t('hudAlive'), this.alive),
    );
    this.root.append(stats, this.top, this.feed);
    this.rank.textContent = '—';
    document.body.append(this.root);
  }

  /** Called every frame. valueCents null = not alive. */
  update(valueCents: bigint | null, aliveSinceMs: number | null, nowMs: number): void {
    const v = valueCents === null ? '—' : formatUsd(cents(valueCents));
    if (v !== this.lastValue) this.value.textContent = this.lastValue = v;
    let a = '—';
    if (aliveSinceMs !== null) {
      const s = Math.max(0, Math.floor((nowMs - aliveSinceMs) / 1000));
      a = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    if (a !== this.lastAlive) this.alive.textContent = this.lastAlive = a;
  }

  setTop(m: Top): void {
    this.rank.textContent =
      m.rank === null ? '—' : t('hudRankOf', { rank: String(m.rank), of: String(m.of) });
    const title = div('title', t('hudTop'));
    // Top five, plus your own row when you're further down.
    const shown = m.rows.slice(0, 5).map((r, i) => ({ r, i }));
    if (m.rank !== null && m.rank > 5 && m.rows[m.rank - 1]) {
      shown.push({ r: m.rows[m.rank - 1] as (typeof m.rows)[number], i: m.rank - 1 });
    }
    const rows = shown.map(({ r, i }) => {
      const row = div(m.rank === i + 1 ? 'row you' : 'row');
      row.append(
        div('n', String(i + 1)),
        div('name', r.name),
        div('amt', formatUsd(cents(BigInt(r.valueCents)))),
      );
      return row;
    });
    this.top.replaceChildren(title, ...rows);
  }

  kill(m: Kill): void {
    const item = div('kill');
    item.append(
      div('who', t('killFeed', { killer: m.killer, victim: m.victim })),
      div('amt', formatUsd(cents(BigInt(m.valueCents)))),
    );
    this.feed.prepend(item);
    while (this.feed.childElementCount > 4) this.feed.lastElementChild?.remove();
    window.setTimeout(() => item.classList.add('gone'), 4500);
    window.setTimeout(() => item.remove(), 5200);
  }
}
