/**
 * Account security in the browser: the Account security dialog (email, 2FA,
 * password, withdrawal addresses, signed-in devices), the sign-in code step,
 * password reset, and the links we email (#verify=, #reset=, #address=).
 */
import qrcode from 'qrcode-generator';
import { cents, formatUsd } from '@arena/shared';
import { t } from './copy/index.js';
import type { CopyKey } from './copy/en.js';
import { api, el } from './dom.js';

export interface SavedAddress {
  address: string;
  label: string | null;
  status: 'pending_email' | 'on_hold' | 'ready';
  addedAt: string;
  usableAfter: string;
}

export interface SecuritySummary {
  email: string;
  emailVerified: boolean;
  hasPassword: boolean;
  twoFactor: boolean;
  recoveryCodesLeft: number;
  withdrawalsFrozenUntil: string | null;
  addressHoldHours: number;
  addresses: SavedAddress[];
  sessions: {
    id: string;
    createdAt: string;
    ip: string;
    userAgent: string | null;
    current: boolean;
  }[];
  securityHolds: boolean;
  twoFactorAboveCents: string;
  freezeHours: number;
}

export interface DialogHost {
  open(...content: Node[]): void;
  close(): void;
  /** Re-read the signed-in account (and redraw the bar). */
  refresh(): Promise<void>;
  /** Sign-in state changed: reconnect the game socket. */
  identityChanged(): void;
  showSignIn(): void;
}

const when = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const short = (a: string): string => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** "Chrome on Windows" from a user agent (proper nouns only; the frame is translated). */
export function deviceName(ua: string | null): string {
  if (!ua) return t('secUnknownDevice');
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'macOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : null;
  if (!browser && !os) return t('secUnknownDevice');
  return t('secDevice', { browser: browser ?? '?', os: os ?? '?' });
}

export const addressStatus = (a: SavedAddress): string =>
  a.status === 'on_hold'
    ? t('secAddrStatus_on_hold', { when: when(a.usableAfter) })
    : t(`secAddrStatus_${a.status}` as CopyKey);

const errText = (prefix: string, code: string | undefined, fallback: CopyKey): string => {
  const key = `${prefix}${code ?? ''}` as CopyKey;
  try {
    return code ? t(key) : t(fallback);
  } catch {
    return t(fallback);
  }
};

export class SecurityUi {
  constructor(private readonly host: DialogHost) {}

  // ------------------------------------------------------ the dialog
  async show(focus?: 'addresses'): Promise<void> {
    const r = await api<SecuritySummary>('/api/security');
    if (!r.ok) return;
    const s = r.data;
    const nodes: Node[] = [el('h2', { textContent: t('security') })];
    if (s.withdrawalsFrozenUntil)
      nodes.push(
        el('p', {
          className: 'notice-box',
          textContent: t('secFrozen', { when: when(s.withdrawalsFrozenUntil) }),
        }),
      );
    const addresses = this.addressesSection(s);
    nodes.push(this.emailSection(s), this.twoFactorSection(s), addresses, this.passwordSection(s));
    nodes.push(this.sessionsSection(s));
    this.host.open(el('div', { className: 'stack security' }, ...nodes));
    if (focus === 'addresses') addresses.scrollIntoView({ block: 'start' });
  }

  private section(title: string, ...children: (Node | string)[]): HTMLElement {
    return el(
      'section',
      { className: 'sec-section' },
      el('h3', { textContent: title }),
      ...children,
    );
  }

  private emailSection(s: SecuritySummary): HTMLElement {
    const status = el('span', {
      className: s.emailVerified ? 'chip ok' : 'chip warn',
      textContent: s.emailVerified ? t('secEmailVerified') : t('secEmailNotYet'),
    });
    const box = this.section(
      t('secEmail'),
      el('p', { className: 'sec-line' }, el('b', { textContent: s.email }), ' ', status),
    );
    if (!s.emailVerified) {
      const msg = el('p', { className: 'muted' });
      box.append(
        el('p', { className: 'muted', textContent: t('secEmailUnverified') }),
        el('button', {
          className: 'secondary small',
          textContent: t('secResend'),
          onclick: async () => {
            const r = await api<{ result: string }>('/api/security/verify/resend', {
              method: 'POST',
              body: {},
            });
            msg.textContent =
              r.data.result === 'rate_limited' ? t('secResendLimited') : t('secResent');
          },
        }),
        msg,
      );
    }
    return box;
  }

  private twoFactorSection(s: SecuritySummary): HTMLElement {
    const above = formatUsd(cents(BigInt(s.twoFactorAboveCents)));
    const box = this.section(t('sec2fa'));
    const msg = el('p', { className: 'error' });
    if (s.twoFactor) {
      const code = el('input', {
        placeholder: t('twoFaCode'),
        autocomplete: 'one-time-code',
        maxLength: 20,
      });
      box.append(
        el('p', { textContent: t('sec2faOn', { n: String(s.recoveryCodesLeft) }) }),
        el('p', {
          className: 'muted',
          textContent: t('sec2faDisablePrompt', { hours: String(s.freezeHours) }),
        }),
        el(
          'div',
          { className: 'amount-row' },
          code,
          el('button', {
            className: 'secondary small',
            textContent: t('sec2faDisable'),
            onclick: async () => {
              const r = await api<{ error?: string }>('/api/security/2fa/disable', {
                method: 'POST',
                body: { code: code.value },
              });
              if (!r.ok) {
                msg.textContent = errText('secErr_', r.data.error, 'secErr_bad_code');
                return;
              }
              await this.host.refresh();
              await this.show();
            },
          }),
        ),
        msg,
      );
      return box;
    }
    box.append(
      el('p', { textContent: t('sec2faOff') }),
      ...(s.securityHolds
        ? [el('p', { className: 'muted', textContent: t('sec2faNeededAbove', { amount: above }) })]
        : []),
      el('button', {
        className: 'primary small',
        textContent: t('sec2faSetup'),
        onclick: () => void this.setupTwoFactor(box),
      }),
    );
    return box;
  }

  private async setupTwoFactor(box: HTMLElement): Promise<void> {
    const r = await api<{ secret: string; uri: string; error?: string }>(
      '/api/security/2fa/setup',
      {
        method: 'POST',
        body: {},
      },
    );
    if (!r.ok) return;
    const qr = qrcode(0, 'M');
    qr.addData(r.data.uri);
    qr.make();
    const img = el('div', { className: 'qr' });
    img.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    const key = r.data.secret.replace(/(.{4})/g, '$1 ').trim();
    const code = el('input', {
      placeholder: '123456',
      inputMode: 'numeric',
      autocomplete: 'one-time-code',
      maxLength: 8,
    });
    const msg = el('p', { className: 'error' });
    const form = el(
      'form',
      { className: 'stack' },
      el('p', { textContent: t('sec2faScan') }),
      img,
      el(
        'p',
        { className: 'muted' },
        `${t('sec2faKey')}: `,
        el('code', { className: 'addr', textContent: key }),
      ),
      el('p', { textContent: t('sec2faEnter') }),
      code,
      msg,
      el('button', { type: 'submit', className: 'primary', textContent: t('sec2faConfirm') }),
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const on = await api<{ recoveryCodes?: string[]; error?: string }>(
        '/api/security/2fa/enable',
        {
          method: 'POST',
          body: { code: code.value },
        },
      );
      if (!on.ok || !on.data.recoveryCodes) {
        msg.textContent = t('sec2faBadCode');
        return;
      }
      this.showRecoveryCodes(on.data.recoveryCodes);
      void this.host.refresh();
    };
    box.replaceChildren(el('h3', { textContent: t('sec2fa') }), form);
    code.focus();
  }

  private showRecoveryCodes(codes: string[]): void {
    const copy = el('button', {
      type: 'button',
      className: 'secondary small',
      textContent: t('sec2faCopyCodes'),
      onclick: async () => {
        await navigator.clipboard.writeText(codes.join('\n'));
        copy.textContent = t('copied');
      },
    });
    this.host.open(
      el(
        'div',
        { className: 'stack' },
        el('h2', { textContent: t('sec2faCodesTitle') }),
        el('p', { textContent: t('sec2faCodesBody') }),
        el(
          'ul',
          { className: 'recovery-codes' },
          ...codes.map((c) => el('li', {}, el('code', { textContent: c }))),
        ),
        copy,
        el('button', {
          className: 'primary',
          textContent: t('sec2faCodesSaved'),
          onclick: () => void this.show(),
        }),
      ),
    );
  }

  private passwordSection(s: SecuritySummary): HTMLElement {
    const box = this.section(t('secPassword'));
    if (!s.hasPassword) {
      box.append(el('p', { className: 'muted', textContent: t('secPasswordNone') }));
      return box;
    }
    const current = el('input', {
      type: 'password',
      placeholder: t('secPasswordCurrent'),
      autocomplete: 'current-password',
    });
    const next = el('input', {
      type: 'password',
      placeholder: t('secPasswordNew'),
      autocomplete: 'new-password',
    });
    const msg = el('p', { className: 'muted' });
    const form = el(
      'form',
      { className: 'stack' },
      current,
      next,
      el('button', { type: 'submit', className: 'secondary', textContent: t('secPasswordChange') }),
      msg,
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const r = await api<{ error?: string }>('/api/security/password', {
        method: 'POST',
        body: { current: current.value, next: next.value },
      });
      msg.className = r.ok ? 'muted' : 'error';
      msg.textContent = r.ok
        ? t('secPasswordChanged', { hours: String(s.freezeHours) })
        : errText('secErr_', r.data.error, 'secErr_bad_password');
      if (r.ok) {
        current.value = '';
        next.value = '';
      }
    };
    box.append(form);
    return box;
  }

  private addressesSection(s: SecuritySummary): HTMLElement {
    const box = this.section(
      t('secAddresses'),
      el('p', {
        className: 'muted',
        textContent: t('secAddressesNote', { hours: String(s.addressHoldHours) }),
      }),
    );
    const list = el('ul', { className: 'sec-list' });
    if (s.addresses.length === 0)
      list.append(el('li', { className: 'muted', textContent: t('secAddressNone') }));
    for (const a of s.addresses) {
      list.append(
        el(
          'li',
          {},
          el(
            'span',
            { className: 'sec-item' },
            el('b', { textContent: a.label ?? short(a.address), title: a.address }),
            el('span', {
              className: a.status === 'ready' ? 'chip ok' : 'chip',
              textContent: addressStatus(a),
            }),
            ...(a.label ? [el('code', { textContent: short(a.address), title: a.address })] : []),
          ),
          el('button', {
            className: 'link danger-link',
            textContent: t('secAddressRemove'),
            onclick: async () => {
              await api('/api/wallet/addresses/remove', {
                method: 'POST',
                body: { address: a.address },
              });
              await this.show('addresses');
            },
          }),
        ),
      );
    }
    const address = el('input', {
      placeholder: t('secAddressPlaceholder'),
      autocomplete: 'off',
      spellcheck: false,
    });
    const label = el('input', { placeholder: t('secAddressLabel'), maxLength: 40 });
    const msg = el('p', { className: 'muted' });
    const form = el(
      'form',
      { className: 'stack' },
      address,
      label,
      el('button', { type: 'submit', className: 'secondary', textContent: t('secAddressAdd') }),
      msg,
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const r = await api<{ usableAfter?: string; resent?: boolean; error?: string }>(
        '/api/wallet/addresses',
        { method: 'POST', body: { address: address.value.trim(), label: label.value } },
      );
      if (!r.ok) {
        msg.className = 'error';
        msg.textContent = errText('secAddrErr_', r.data.error, 'secAddrErr_invalid_address');
        return;
      }
      await this.show('addresses');
      const after = document.querySelector('.sec-section .added-msg');
      if (after)
        after.textContent = r.data.resent
          ? t('secAddressResent')
          : t('secAddressAdded', { when: when(r.data.usableAfter ?? new Date().toISOString()) });
    };
    box.append(list, el('p', { className: 'muted added-msg' }), form);
    return box;
  }

  private sessionsSection(s: SecuritySummary): HTMLElement {
    const list = el('ul', { className: 'sec-list' });
    for (const x of s.sessions) {
      list.append(
        el(
          'li',
          {},
          el(
            'span',
            { className: 'sec-item' },
            el('b', { textContent: deviceName(x.userAgent) }),
            ...(x.current
              ? [el('span', { className: 'chip ok', textContent: t('secThisDevice') })]
              : []),
            el('span', {
              className: 'muted',
              textContent: t('secSignedIn', { when: when(x.createdAt), ip: x.ip }),
            }),
          ),
        ),
      );
    }
    return this.section(
      t('secSessions'),
      list,
      el('button', {
        className: 'secondary small',
        textContent: t('secSignOutOthers'),
        disabled: s.sessions.length <= 1,
        onclick: async () => {
          const r = await api<{ revoked: number }>('/api/security/sessions/revoke-others', {
            method: 'POST',
            body: {},
          });
          await this.show();
          const m = document.querySelector('.security .sessions-msg');
          if (m) m.textContent = t('secSignedOutOthers', { n: String(r.data.revoked ?? 0) });
        },
      }),
      el('p', { className: 'muted sessions-msg' }),
    );
  }

  // ------------------------------------------------- sign-in helpers
  forgotPassword(prefill = ''): void {
    const email = el('input', {
      type: 'email',
      placeholder: t('email'),
      autocomplete: 'email',
      value: prefill,
    });
    const msg = el('p', { className: 'muted' });
    const send = el('button', {
      type: 'submit',
      className: 'primary',
      textContent: t('resetSend'),
    });
    const form = el(
      'form',
      { className: 'stack' },
      el('h2', { textContent: t('resetTitle') }),
      el('p', { textContent: t('resetIntro') }),
      email,
      send,
      msg,
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      send.disabled = true;
      const r = await api<{ error?: string }>('/api/auth/reset/request', {
        method: 'POST',
        body: { email: email.value },
      });
      send.disabled = false;
      msg.textContent = r.status === 429 ? t('secErr_rate_limited') : t('resetSent');
    };
    this.host.open(form);
  }

  /** Password (or Google) accepted and 2FA is on: ask for the code. */
  twoFactorPrompt(): void {
    const code = el('input', {
      placeholder: t('twoFaCode'),
      autocomplete: 'one-time-code',
      maxLength: 20,
    });
    const msg = el('p', { className: 'error' });
    const form = el(
      'form',
      { className: 'stack' },
      el('h2', { textContent: t('twoFaTitle') }),
      el('p', { textContent: t('twoFaPrompt') }),
      code,
      msg,
      el('button', { type: 'submit', className: 'primary', textContent: t('twoFaVerify') }),
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const r = await api<{ error?: string }>('/api/auth/2fa', {
        method: 'POST',
        body: { code: code.value },
      });
      if (!r.ok) {
        if (r.data.error === 'expired') {
          msg.textContent = t('twoFaExpired');
          window.setTimeout(() => this.host.showSignIn(), 1500);
        } else msg.textContent = r.status === 429 ? t('secErr_rate_limited') : t('twoFaBad');
        return;
      }
      this.host.close();
      await this.host.refresh();
      this.host.identityChanged();
    };
    this.host.open(form);
  }

  // -------------------------------------------------------- email links
  /** Handle a link from one of our emails (in the URL fragment), or the Google 2FA step. */
  async handleLinks(): Promise<void> {
    const params = new URLSearchParams(location.search);
    if (params.get('auth') === '2fa') {
      history.replaceState(null, '', location.pathname);
      this.twoFactorPrompt();
      return;
    }
    const m = /^#(verify|reset|address)=([A-Za-z0-9_-]{20,100})$/.exec(location.hash);
    if (!m) return;
    // Drop the token from the address bar (and from history) straight away.
    history.replaceState(null, '', location.pathname + location.search);
    const [, kind, token] = m as unknown as [string, 'verify' | 'reset' | 'address', string];
    if (kind === 'verify') {
      const r = await api('/api/auth/verify', { method: 'POST', body: { token } });
      this.notice(r.ok ? t('verifyDone') : t('verifyBad'));
      if (r.ok) void this.host.refresh();
    } else if (kind === 'reset') this.resetForm(token);
    else await this.confirmAddress(token);
  }

  private notice(text: string): void {
    this.host.open(
      el(
        'div',
        { className: 'stack' },
        el('p', { textContent: text }),
        el('button', {
          className: 'primary',
          textContent: t('close'),
          onclick: () => this.host.close(),
        }),
      ),
    );
  }

  private resetForm(token: string): void {
    const pw = el('input', {
      type: 'password',
      placeholder: t('secPasswordNew'),
      autocomplete: 'new-password',
    });
    const msg = el('p', { className: 'error' });
    const form = el(
      'form',
      { className: 'stack' },
      el('h2', { textContent: t('resetNewTitle') }),
      el('p', { className: 'muted', textContent: t('resetNewNote') }),
      pw,
      msg,
      el('button', { type: 'submit', className: 'primary', textContent: t('resetSave') }),
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const r = await api<{ error?: string }>('/api/auth/reset', {
        method: 'POST',
        body: { token, password: pw.value },
      });
      if (!r.ok) {
        msg.textContent =
          r.data.error === 'weak_password' ? t('secErr_weak_password') : t('resetBadLink');
        return;
      }
      await this.host.refresh();
      this.host.identityChanged();
      this.notice(t('resetDone'));
    };
    this.host.open(form);
  }

  private async confirmAddress(token: string): Promise<void> {
    const peek = await api<{ address?: string }>('/api/wallet/addresses/confirm', {
      method: 'POST',
      body: { token, preview: true },
    });
    if (!peek.ok || !peek.data.address) {
      this.notice(t('addrConfirmBad'));
      return;
    }
    const address = peek.data.address;
    this.host.open(
      el(
        'div',
        { className: 'stack' },
        el('h2', { textContent: t('addrConfirmTitle') }),
        el('p', { textContent: t('addrConfirmBody') }),
        el('code', { className: 'addr', textContent: address }),
        el('button', {
          className: 'primary',
          textContent: t('addrConfirmButton'),
          onclick: async () => {
            const r = await api<{ usableAfter?: string }>('/api/wallet/addresses/confirm', {
              method: 'POST',
              body: { token },
            });
            this.notice(
              r.ok && r.data.usableAfter
                ? t('addrConfirmDone', { when: when(r.data.usableAfter) })
                : t('addrConfirmBad'),
            );
          },
        }),
        el('p', { className: 'muted', textContent: t('addrConfirmNotMe') }),
      ),
    );
  }
}
