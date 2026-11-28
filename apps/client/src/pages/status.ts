/**
 * /status: live health of each part of the service and the incident history,
 * refreshed every 30 seconds. Every state shown comes from a real server check.
 */
import { t } from '../copy/index.js';
import type { CopyKey } from '../copy/en.js';
import { api, el } from '../dom.js';
import { renderPage, section } from './chrome.js';

type State = 'ok' | 'degraded' | 'down';
interface Summary {
  generatedAt: string;
  components: { id: string; state: State; detail: Record<string, number> }[];
  incidents: {
    id: string;
    title: string;
    body: string;
    severity: 'minor' | 'major' | 'maintenance';
    startedAt: string;
    resolvedAt: string | null;
    resolution: string | null;
  }[];
}

const when = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** Text and a symbol as well as colour, so the state never depends on colour alone. */
const MARK: Record<State, string> = { ok: '✓', degraded: '!', down: '✕' };

function stateChip(s: State): HTMLElement {
  return el(
    'span',
    { className: `pg-state ${s}` },
    el('span', { textContent: MARK[s], ariaHidden: 'true' }),
    t(`pgState_${s}` as CopyKey),
  );
}

function detailFor(c: Summary['components'][number]): string {
  if (c.id === 'game' && c.detail['players'] !== undefined)
    return t('pgDetailPlayers', { n: String(c.detail['players']) });
  if (c.id === 'withdrawals' && (c.detail['queued'] ?? 0) > 0)
    return t('pgDetailQueued', { n: String(c.detail['queued']) });
  if (c.id === 'price' && c.state !== 'ok') return t('pgDetailPrice');
  return '';
}

async function load(): Promise<Node[]> {
  let summary: Summary | null = null;
  let gameOnly = false;
  try {
    const r = await api<Summary>('/api/status/summary');
    if (r.ok) summary = r.data;
    else if (r.status === 404) {
      // No database on this server: only the game runs, so only the game is shown.
      const g = await api<{ players?: number; tickMs?: number }>('/api/status');
      if (g.ok) {
        gameOnly = true;
        summary = {
          generatedAt: new Date().toISOString(),
          components: [
            {
              id: 'game',
              state: (g.data.tickMs ?? 0) > 40 ? 'degraded' : 'ok',
              detail: { players: g.data.players ?? 0 },
            },
          ],
          incidents: [],
        };
      }
    }
  } catch {
    summary = null;
  }
  if (!summary)
    return [el('p', { className: 'pg-banner down', textContent: t('pgStatusUnreachable') })];

  const worst: State = summary.components.some((c) => c.state === 'down')
    ? 'down'
    : summary.components.some((c) => c.state === 'degraded')
      ? 'degraded'
      : 'ok';
  const banner = el('p', {
    className: `pg-banner ${worst}`,
    textContent:
      worst === 'ok'
        ? t('pgStatusOk')
        : worst === 'degraded'
          ? t('pgStatusSome')
          : t('pgStatusDown'),
  });
  const rows = el(
    'ul',
    { className: 'pg-components' },
    ...summary.components.map((c) => {
      const detail = detailFor(c);
      return el(
        'li',
        {},
        el(
          'span',
          { className: 'pg-comp-name' },
          el('b', { textContent: t(`pgComp_${c.id}` as CopyKey) }),
          ...(detail ? [el('small', { textContent: detail })] : []),
        ),
        stateChip(c.state),
      );
    }),
  );
  const incidents =
    summary.incidents.length === 0
      ? el('p', { className: 'muted', textContent: t('pgStatusNoIncidents') })
      : el(
          'ul',
          { className: 'pg-incidents' },
          ...summary.incidents.map((i) =>
            el(
              'li',
              { className: i.resolvedAt ? 'resolved' : 'open' },
              el(
                'div',
                { className: 'pg-inc-head' },
                el('b', { textContent: i.title }),
                el('span', {
                  className: `pg-tag ${i.severity}`,
                  textContent: t(`pgSev_${i.severity}` as CopyKey),
                }),
              ),
              el('small', {
                textContent: `${when(i.startedAt)} · ${i.resolvedAt ? t('pgStatusResolved', { when: when(i.resolvedAt) }) : t('pgStatusOngoing')}`,
              }),
              ...(i.body ? [el('p', { textContent: i.body })] : []),
              ...(i.resolution ? [el('p', { className: 'muted', textContent: i.resolution })] : []),
            ),
          ),
        );
  return [
    banner,
    rows,
    el('p', {
      className: 'muted',
      textContent: t('pgStatusChecked', { when: when(summary.generatedAt) }),
    }),
    ...(gameOnly ? [el('p', { className: 'muted', textContent: t('pgStatusGameOnly') })] : []),
    el('p', { className: 'pg-note', textContent: t('pgStatusMoney') }),
    section(t('pgStatusIncidents'), incidents),
    el('p', { className: 'muted', textContent: t('pgStatusNote') }),
  ];
}

async function main(): Promise<void> {
  const live = el('div', { className: 'pg-live', ariaLive: 'polite' });
  renderPage('/status', 'pgStatusTitle', null, live);
  const refresh = async (): Promise<void> => live.replaceChildren(...(await load()));
  await refresh();
  window.setInterval(() => void refresh(), 30_000);
}

void main();
