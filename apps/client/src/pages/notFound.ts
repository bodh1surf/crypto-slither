/** The branded 404 page (static hosts serve 404.html for unknown paths). */
import { t } from '../copy/index.js';
import { el } from '../dom.js';
import { renderPage } from './chrome.js';

renderPage(
  '',
  'pg404Title',
  'pg404Lead',
  el('p', {}, el('a', { className: 'pg-cta', href: '/', textContent: t('pg404Play') })),
);
