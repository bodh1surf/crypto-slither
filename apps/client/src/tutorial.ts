/**
 * Practice tutorial: three short steps the first time a player enters practice
 * (steer, boost, cash out). The last step states the fee, one of the four places
 * the spec requires it to appear. Shown once per browser.
 */
import { t } from './copy/index.js';
import type { CopyKey } from './copy/en.js';

const STEPS: [CopyKey, CopyKey, CopyKey][] = [
  ['tutorial1Title', 'tutorial1Body', 'tutorial1BodyTouch'],
  ['tutorial2Title', 'tutorial2Body', 'tutorial2BodyTouch'],
  ['tutorial3Title', 'tutorial3Body', 'tutorial3BodyTouch'],
];
const KEY = 'tutorialDone';

/** `touch`: word the steps for the on-screen controls instead of mouse and keys. */
export function maybeShowTutorial(touch = false): void {
  if (localStorage.getItem(KEY) === '1' || document.querySelector('.tutorial')) return;
  const card = document.createElement('div');
  card.className = 'tutorial';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-live', 'polite');
  let i = 0;
  const render = (): void => {
    const [title, body, bodyTouch] = STEPS[i] as [CopyKey, CopyKey, CopyKey];
    const step = document.createElement('div');
    step.className = 'step';
    step.textContent = t('tutorialStep', { n: String(i + 1) });
    const h = document.createElement('b');
    h.textContent = t(title);
    const p = document.createElement('p');
    p.textContent = t(touch ? bodyTouch : body);
    const next = document.createElement('button');
    next.className = 'primary small';
    next.textContent = i < STEPS.length - 1 ? t('tutorialNext') : t('tutorialDone');
    next.onclick = () => {
      if (i < STEPS.length - 1) {
        i++;
        render();
      } else {
        localStorage.setItem(KEY, '1');
        card.remove();
      }
    };
    card.replaceChildren(step, h, p, next);
  };
  render();
  document.body.append(card);
}
