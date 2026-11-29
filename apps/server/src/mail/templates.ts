/**
 * Email wording. Plain and short: what happened, the one action, and what to do
 * if it wasn't you. Every message has a text part; the HTML part is the same
 * words with one button.
 */
import type { Mail } from './mailer.js';

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const BRAND = 'Snake Arena';

function build(
  kind: string,
  to: string,
  subject: string,
  paragraphs: string[],
  action?: { label: string; url: string },
  footer = 'If this wasn’t you, change your password and turn on two-factor sign-in.',
): Mail {
  const text = [
    ...paragraphs,
    ...(action ? [`${action.label}: ${action.url}`] : []),
    footer,
    `— ${BRAND}`,
  ].join('\n\n');
  const p = (s: string): string =>
    `<p style="margin:0 0 14px;font:15px/1.5 system-ui,sans-serif;color:#1d1830">${esc(s)}</p>`;
  const button = action
    ? `<p style="margin:20px 0"><a href="${esc(action.url)}" style="display:inline-block;padding:11px 18px;border-radius:9px;background:#7c3aed;color:#fff;font:600 15px system-ui,sans-serif;text-decoration:none">${esc(action.label)}</a></p>` +
      p(`Or paste this link into your browser: ${action.url}`)
    : '';
  const html =
    `<div style="max-width:520px;margin:0 auto;padding:24px">` +
    `<p style="margin:0 0 18px;font:700 18px system-ui,sans-serif;color:#7c3aed">${BRAND}</p>` +
    paragraphs.map(p).join('') +
    button +
    `<p style="margin:22px 0 0;font:13px/1.5 system-ui,sans-serif;color:#6b6585">${esc(footer)}</p>` +
    `</div>`;
  return { to, subject, text, html, kind };
}

export const mail = {
  verify: (to: string, name: string, url: string): Mail =>
    build(
      'verify',
      to,
      `Confirm your email for ${BRAND}`,
      [
        `Hi ${name}, please confirm this is your email address.`,
        'You need a confirmed email to withdraw. The link works for 48 hours.',
      ],
      { label: 'Confirm my email', url },
      'If you didn’t create an account, you can ignore this email.',
    ),

  reset: (to: string, url: string, freezeHours: number): Mail =>
    build(
      'reset',
      to,
      `Reset your ${BRAND} password`,
      [
        'Someone asked to reset the password for this account. The link works for 30 minutes and only once.',
        `After a reset you are signed out everywhere, and withdrawals pause for ${freezeHours} hours to protect your balance.`,
      ],
      { label: 'Choose a new password', url },
      'If you didn’t ask for this, ignore this email. Your password has not changed.',
    ),

  address: (to: string, address: string, holdHours: number, url: string): Mail =>
    build(
      'address',
      to,
      'Confirm a new withdrawal address',
      [
        `A new withdrawal address was added to your account: ${address}`,
        `If you confirm it, you can withdraw to it ${holdHours} hours after it was added. The hold gives you time to react if someone else got into your account.`,
      ],
      { label: 'Confirm this address', url },
      'If you didn’t add this address, don’t click the link. Change your password and remove the address in your wallet.',
    ),

  passwordChanged: (to: string, freezeHours: number): Mail =>
    build('password_changed', to, `Your ${BRAND} password was changed`, [
      'The password for your account was just changed, and other devices were signed out.',
      `Withdrawals are paused for ${freezeHours} hours as a precaution.`,
    ]),

  twoFactorOn: (to: string): Mail =>
    build('two_factor_on', to, 'Two-factor sign-in is on', [
      'Two-factor sign-in was turned on for your account. You’ll need a code from your authenticator app to sign in and to withdraw.',
    ]),

  twoFactorOff: (to: string, freezeHours: number): Mail =>
    build('two_factor_off', to, 'Two-factor sign-in was turned off', [
      'Two-factor sign-in was turned off for your account.',
      `Withdrawals are paused for ${freezeHours} hours as a precaution.`,
    ]),
};
