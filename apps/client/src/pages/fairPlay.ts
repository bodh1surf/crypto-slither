/**
 * /fair-play: what decides a game, the only random parts (docs/CHANCE.md),
 * what we never do, the player rules, and our live reserves and payouts.
 */
import { cents, formatSol, formatUsd, lamports } from '@arena/shared';
import { t } from '../copy/index.js';
import type { CopyKey } from '../copy/en.js';
import { api, el } from '../dom.js';
import { list, renderPage, section } from './chrome.js';

const CHANCE: [CopyKey, CopyKey][] = [
  ['pgFairSpawn', 'pgFairSpawnA'],
  ['pgFairFood', 'pgFairFoodA'],
  ['pgFairTie', 'pgFairTieA'],
  ['pgFairScatter', 'pgFairScatterA'],
  ['pgFairBots', 'pgFairBotsA'],
];

interface Reserves {
  cashUsdCents: string | null;
  liabilitiesCents: string;
  ratioBps: string | null;
  hotWalletAddress: string;
}

const solscan = (kind: 'account' | 'tx', id: string, cluster: string): string =>
  `https://solscan.io/${kind}/${id}${cluster === 'devnet' ? '?cluster=devnet' : ''}`;

async function reservesSection(): Promise<HTMLElement> {
  const box = section(t('pgFairProofTitle'), el('p', { textContent: t('pgFairProofLead') }));
  const [res, trust, payouts] = await Promise.all([
    api<Reserves>('/api/reserves'),
    api<{ cluster: string }>('/api/trust'),
    api<{ sol: string; signature: string; at: string }[]>('/api/payouts'),
  ]);
  if (!res.ok || !trust.ok) {
    box.append(el('p', { className: 'muted', textContent: t('pgFairUnavailable') }));
    return box;
  }
  const r = res.data;
  const cluster = trust.data.cluster;
  const ratio = r.ratioBps === null ? '—' : (Number(r.ratioBps) / 10000).toFixed(2);
  const stat = (label: string, value: string, note?: string): HTMLElement =>
    el(
      'div',
      { className: 'pg-stat' },
      el('span', { textContent: label }),
      el('b', { textContent: value }),
      ...(note ? [el('small', { textContent: note })] : []),
    );
  box.append(
    el(
      'div',
      { className: 'pg-stats' },
      stat(t('pgFairRatio'), ratio, t('pgFairRatioNote')),
      stat(
        t('pgFairHeld'),
        r.cashUsdCents === null ? '—' : formatUsd(cents(BigInt(r.cashUsdCents))),
      ),
      stat(t('pgFairOwed'), formatUsd(cents(BigInt(r.liabilitiesCents)))),
    ),
    el(
      'p',
      {},
      `${t('pgFairWallet')}: `,
      el('a', {
        href: solscan('account', r.hotWalletAddress, cluster),
        textContent: r.hotWalletAddress,
        className: 'pg-mono',
        rel: 'noopener',
        target: '_blank',
      }),
    ),
    el('h3', { textContent: t('pgFairPayouts') }),
  );
  const rows = payouts.ok ? payouts.data.slice(0, 10) : [];
  if (rows.length === 0)
    box.append(el('p', { className: 'muted', textContent: t('pgFairNoPayouts') }));
  else
    box.append(
      el(
        'ul',
        { className: 'pg-payouts' },
        ...rows.map((p) =>
          el(
            'li',
            {},
            el('span', { textContent: new Date(p.at).toLocaleString() }),
            el('b', { textContent: formatSol(lamports(BigInt(p.sol))) }),
            el('a', {
              href: solscan('tx', p.signature, cluster),
              textContent: `${p.signature.slice(0, 10)}…`,
              className: 'pg-mono',
              rel: 'noopener',
              target: '_blank',
            }),
          ),
        ),
      ),
    );
  return box;
}

async function main(): Promise<void> {
  const chance = el(
    'dl',
    { className: 'pg-chance' },
    ...CHANCE.flatMap(([q, a]) => [
      el('dt', { textContent: t(q) }),
      el('dd', { textContent: t(a) }),
    ]),
  );
  renderPage(
    '/fair-play',
    'pgFairTitle',
    'pgFairLead',
    section(t('pgFairDecidesTitle'), el('p', { textContent: t('pgFairDecides') })),
    section(t('pgFairChanceTitle'), el('p', { textContent: t('pgFairChanceLead') }), chance),
    section(
      t('pgFairNeverTitle'),
      list(
        (['pgFairNever1', 'pgFairNever2', 'pgFairNever3', 'pgFairNever4'] as const).map((k) =>
          t(k),
        ),
        'pg-checks',
      ),
    ),
    section(
      t('pgFairRulesTitle'),
      list(
        (['pgFairRule1', 'pgFairRule2', 'pgFairRule3', 'pgFairRule4', 'pgFairRule5'] as const).map(
          (k) => t(k),
        ),
      ),
    ),
    await reservesSection(),
  );
}

void main();
