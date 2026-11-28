/**
 * Shared frame for the public trust pages (/fees, /fair-play, /status): brand
 * header with page links, a readable column, and a footer back to the game.
 */
import '../styles/tokens.css';
import '../styles/pages.css';
import { t } from '../copy/index.js';
import type { CopyKey } from '../copy/en.js';
import { el } from '../dom.js';

const PAGES: [string, CopyKey][] = [
  ['/fees', 'pgNavFees'],
  ['/fair-play', 'pgNavFair'],
  ['/status', 'pgNavStatus'],
];

export function section(title: string, ...children: (Node | string)[]): HTMLElement {
  return el('section', { className: 'pg-section' }, el('h2', { textContent: title }), ...children);
}

export function list(items: string[], className = ''): HTMLUListElement {
  return el('ul', { className }, ...items.map((x) => el('li', { textContent: x })));
}

/** Render the page: `path` marks the current link; content goes in the main column. */
export function renderPage(
  path: string,
  title: CopyKey,
  lead: CopyKey | null,
  ...content: Node[]
): void {
  document.title = `${t(title)} · Snake Arena`;
  const nav = el('nav', { className: 'pg-nav', ariaLabel: t('pgNavLabel') });
  for (const [href, key] of PAGES) {
    const a = el('a', { href, textContent: t(key) });
    if (href === path) a.setAttribute('aria-current', 'page');
    nav.append(a);
  }
  const brand = el(
    'a',
    { className: 'pg-brand', href: '/' },
    el('img', { src: '/brand/mark-256.png', alt: '', width: 36, height: 36 }),
    el('span', { className: 'wordmark' }, 'Snake', el('span', { textContent: 'Arena' })),
  );
  const root = document.getElementById('page');
  if (!root) return;
  root.replaceChildren(
    el('header', { className: 'pg-head' }, brand, nav),
    el(
      'main',
      { className: 'pg-main' },
      el('h1', { textContent: t(title) }),
      ...(lead ? [el('p', { className: 'pg-lead', textContent: t(lead) })] : []),
      ...content,
    ),
    el(
      'footer',
      { className: 'pg-foot' },
      el('a', { href: '/', textContent: `← ${t('pgBack')}` }),
      el('a', { href: '/#terms', textContent: t('pgNavTerms') }),
      el('span', { textContent: t('tagline') }),
    ),
  );
}
