/**
 * /fees: the one fee, per game, with exact break-even amounts and a calculator.
 * Uses the same shared tier table and integer rule as the server, so the
 * numbers here are the numbers a cash-out produces.
 */
import {
  MIN_CASHOUT,
  TIERS,
  bpsOf,
  cents,
  formatUsd,
  type Tier,
  type UsdCents,
} from '@arena/shared';
import { t } from '../copy/index.js';
import { api, el } from '../dom.js';
import { list, renderPage, section } from './chrome.js';

const TIER_LIST: Tier[] = [TIERS.usd1, TIERS.usd10, TIERS.usd100];

export function feeOf(gross: UsdCents, tier: Tier): UsdCents {
  const pct = bpsOf(gross, tier.rakeBps);
  return pct < tier.rakeCap ? pct : tier.rakeCap;
}
const netOf = (gross: UsdCents, tier: Tier): bigint => gross - feeOf(gross, tier);

/** The smallest cash-out whose payout reaches the stake (or beats it, with `strict`). */
export function threshold(tier: Tier, strict: boolean): UsdCents {
  for (let c = tier.stake; c < tier.stake * 3n; c++) {
    const n = netOf(cents(c), tier);
    if (strict ? n > tier.stake : n >= tier.stake) return cents(c);
  }
  return tier.stake;
}

const usd = (c: bigint): string => formatUsd(cents(c < 0n ? -c : c));
const signed = (c: bigint): string => (c > 0n ? `+${usd(c)}` : c < 0n ? `−${usd(c)}` : usd(0n));
/** Whole-dollar stakes read as "$1", not "$1.00". */
const stakeLabel = (c: bigint): string => (c % 100n === 0n ? `$${(c / 100n).toString()}` : usd(c));
const gameName = (tier: Tier): string => t('pgFeesGame', { stake: stakeLabel(tier.stake) });

async function main(): Promise<void> {
  const flags = await api<{ tier10?: boolean; tier100?: boolean }>('/api/flags');
  const open = (tier: Tier): boolean =>
    tier.id === 'usd1' ||
    (tier.id === 'usd10' && flags.data.tier10 === true) ||
    (tier.id === 'usd100' && flags.data.tier100 === true);

  // The table: fee rule and the exact amounts that matter, per game.
  const table = el('table', { className: 'pg-table' });
  table.append(
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        ...(['pgFeesColGame', 'pgFeesColFee', 'pgFeesColEven', 'pgFeesColProfit'] as const).map(
          (k) => el('th', { textContent: t(k) }),
        ),
      ),
    ),
  );
  const body = el('tbody');
  for (const tier of TIER_LIST) {
    body.append(
      el(
        'tr',
        {},
        el(
          'td',
          {},
          el('b', { textContent: gameName(tier) }),
          ...(open(tier)
            ? []
            : [el('span', { className: 'pg-tag', textContent: t('pgFeesNotOpen') })]),
        ),
        el('td', {
          className: 'nowrap',
          textContent: t('pgFeesRate', { cap: stakeLabel(tier.rakeCap) }),
        }),
        el('td', { className: 'num', textContent: usd(threshold(tier, false)) }),
        el('td', { className: 'num', textContent: usd(threshold(tier, true)) }),
      ),
    );
  }
  table.append(body);

  // The calculator.
  const game = el('select', { id: 'calcGame' });
  for (const tier of TIER_LIST)
    game.append(el('option', { value: tier.id, textContent: gameName(tier) }));
  const amount = el('input', { id: 'calcAmount', inputMode: 'decimal', value: '2.00' });
  const out = el('div', { className: 'pg-calc-out', ariaLive: 'polite' });
  const calc = (): void => {
    const tier = TIERS[game.value as Tier['id']];
    const m = /^\s*\$?(\d{1,9})(?:\.(\d{1,2}))?\s*$/.exec(amount.value);
    if (!m) {
      out.replaceChildren(el('p', { className: 'muted', textContent: t('pgFeesCalcBad') }));
      return;
    }
    const gross = cents(BigInt(m[1] as string) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0'));
    if (gross < MIN_CASHOUT) {
      out.replaceChildren(
        el('p', { className: 'muted', textContent: t('pgFeesCalcMin', { min: usd(MIN_CASHOUT) }) }),
      );
      return;
    }
    const fee = feeOf(gross, tier);
    const net = gross - fee;
    const diff = net - tier.stake;
    const row = (k: string, v: string, cls = ''): HTMLElement =>
      el(
        'div',
        { className: `pg-calc-row ${cls}` },
        el('span', { textContent: k }),
        el('b', { textContent: v }),
      );
    out.replaceChildren(
      row(t('pgFeesCalcFee'), usd(fee)),
      row(t('pgFeesCalcGet'), usd(net), 'strong'),
      row(
        t('pgFeesCalcVs', { stake: stakeLabel(tier.stake) }),
        signed(diff),
        diff > 0n ? 'up' : diff < 0n ? 'down' : '',
      ),
    );
  };
  game.onchange = calc;
  amount.oninput = calc;
  calc();
  const field = (id: string, label: string, control: HTMLElement): HTMLElement =>
    el('div', { className: 'pg-field' }, el('label', { htmlFor: id, textContent: label }), control);
  const calculator = el(
    'div',
    { className: 'pg-calc' },
    field('calcGame', t('pgFeesCalcGame'), game),
    field('calcAmount', t('pgFeesCalcAmount'), amount),
    out,
  );

  // Worked examples per game: cashing out just the stake (a loss), and a win big enough for the cap.
  const examples: string[] = [];
  for (const tier of TIER_LIST) {
    const capFrom = (tier.rakeCap * 10000n) / tier.rakeBps;
    const big = (capFrom > tier.stake * 2n ? capFrom : tier.stake * 2n) + tier.stake;
    const amounts = [tier.stake, big];
    for (const g of amounts) {
      const fee = feeOf(cents(g), tier);
      examples.push(
        t('pgFeesExample', {
          stake: stakeLabel(tier.stake),
          gross: usd(g),
          fee: usd(fee),
          net: usd(g - fee),
          diff: signed(g - fee - tier.stake),
        }),
      );
    }
  }

  renderPage(
    '/fees',
    'pgFeesTitle',
    'pgFeesLead',
    section(
      t('pgFeesHowTitle'),
      el(
        'ol',
        {},
        ...(['pgFeesHow1', 'pgFeesHow2', 'pgFeesHow3', 'pgFeesHow4'] as const).map((k) =>
          el('li', { textContent: t(k) }),
        ),
      ),
    ),
    section(
      t('pgFeesTableTitle'),
      el('p', { className: 'muted', textContent: t('pgFeesTableNote') }),
      el('div', { className: 'pg-scroll' }, table),
    ),
    section(t('pgFeesCalcTitle'), calculator),
    section(t('pgFeesExamplesTitle'), list(examples, 'pg-examples')),
    section(
      t('pgFeesOtherTitle'),
      list(
        ['pgFeesOther1', 'pgFeesOther2', 'pgFeesOther3', 'pgFeesOther4', 'pgFeesOther5'].map((k) =>
          t(k as 'pgFeesOther1'),
        ),
      ),
    ),
  );
}

void main();
