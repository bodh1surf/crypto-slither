/**
 * Account bar, sign-up/sign-in, Terms, wallet (deposit), how-to-play, FAQ
 * and trust footer. Plain DOM; every string comes from copy/en.ts.
 */
import qrcode from 'qrcode-generator';
import {
  cents,
  centsToLamportsFloor,
  formatSol,
  formatSolShort,
  formatUsd,
  lamports,
  levelOf,
  microUsdPerSol,
  nextLevelReward,
  skinById,
} from '@arena/shared';
import { t } from './copy/index.js';
import type { CopyKey } from './copy/en.js';
import { savedControlMode } from './touch.js';
import { Renderer } from './render.js';
import { icon, type IconName } from './icons.js';
import { previewVolume } from './audio.js';
import { getSettings, updateSettings, type FpsCap, type Quality } from './settings.js';
import { api, el } from './dom.js';
import { SecurityUi, addressStatus, short, type SecuritySummary } from './security.js';

interface Me {
  accountId: string;
  displayName: string;
  balanceCents: string;
  needsTermsAcceptance: boolean;
  xp: number;
  gamesPlayed: number;
  kills: number;
  cashouts: number;
  showOnLeaderboard: boolean;
}

interface Board {
  period: 'all' | 'week';
  players: number;
  rows: { rank: number; name: string; winningsCents: string; xp: number }[];
}
interface Terms {
  version: number;
  hash: string;
  markdown: string;
}
interface DepositInfo {
  address: string;
  cluster: string;
  minDepositDisplay: string;
  solanaPayUri: string;
}

/** Facebook, Instagram, TikTok and other in-app browsers break wallet deep links. */
export function isInAppBrowser(ua = navigator.userAgent): boolean {
  return /FBAN|FBAV|Instagram|TikTok|BytedanceWebview|musical_ly/i.test(ua);
}

const isTouch = (): boolean =>
  window.matchMedia('(pointer: coarse)').matches && 'ontouchstart' in window;

export class AccountUi {
  me: Me | null = null;
  private terms: Terms | null = null;
  private readonly bar = el('div', { className: 'account-bar' });
  private readonly modal = el('div', { className: 'modal', hidden: true });
  /** Called when sign-in state changes so the game socket can reconnect with the new identity. */
  onIdentityChange: () => void = () => {};
  private readonly security = new SecurityUi({
    open: (...n) => this.open(...n),
    close: () => this.close(),
    refresh: () => this.refresh(),
    identityChanged: () => this.onIdentityChange(),
    showSignIn: () => void this.showAuth('login'),
  });

  constructor(private readonly moneyEnabled: boolean) {
    document.body.append(this.bar, this.modal);
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) this.close();
    });
    window.addEventListener('keydown', (e) => this.trapKeys(e));
    // An emailed link pasted into a tab that already has the game open is only a hash change.
    window.addEventListener('hashchange', () => void this.handleLinks());
    void this.renderFooter();
    if (moneyEnabled) this.startGlobalWinnings();
  }

  async refresh(): Promise<void> {
    if (!this.moneyEnabled) {
      this.renderBar();
      return;
    }
    const r = await api<Me>('/api/me');
    this.me = r.ok ? r.data : null;
    this.renderBar();
    void this.renderLobbyExtras();
    if (this.me?.needsTermsAcceptance) void this.showTerms(true);
  }

  private readonly welcome = el('div', { className: 'welcome' });
  private priceTimer: number | null = null;
  private lastVolume = 70;

  private iconButton(name: IconName, label: string, onclick: () => void): HTMLButtonElement {
    const b = el('button', { className: 'icon-btn', title: label, ariaLabel: label, onclick });
    b.append(icon(name));
    return b;
  }

  private renderBar(): void {
    this.bar.replaceChildren();
    if (!this.welcome.isConnected) document.body.append(this.welcome);
    const name = this.me?.displayName ?? t('welcomeGuest');
    this.welcome.replaceChildren(
      `${t('welcome')} `,
      el('span', { className: this.me ? 'you' : 'guest', textContent: name }),
    );

    // SOL price, from the server's own feed (display only).
    const price = el('div', { className: 'price-chip', title: t('solPrice') });
    const loadPrice = async (): Promise<void> => {
      const r = await api<{ priceMicroUsd: string | null }>('/api/reserves');
      const micro = r.ok && r.data.priceMicroUsd ? BigInt(r.data.priceMicroUsd) : null;
      price.replaceChildren(
        el('span', { className: micro ? 'dot live' : 'dot' }),
        el('span', { className: 'sym', textContent: 'SOL' }),
        el('b', { textContent: micro ? formatUsd(cents(micro / 10_000n)) : '—' }),
      );
    };
    if (this.moneyEnabled) {
      void loadPrice();
      if (this.priceTimer === null)
        this.priceTimer = window.setInterval(() => void loadPrice(), 15_000);
    }

    const sound = this.iconButton(getSettings().volume > 0 ? 'volume' : 'mute', t('sound'), () => {
      const v = getSettings().volume;
      if (v > 0) this.lastVolume = v;
      updateSettings({ volume: v > 0 ? 0 : this.lastVolume || 70 });
      this.renderBar();
    });
    const group = el(
      'div',
      { className: 'bar-icons' },
      ...(this.moneyEnabled ? [price] : []),
      sound,
      this.iconButton('gear', t('settings'), () => this.showSettings()),
      this.iconButton('help', t('howToPlay'), () => this.showHowTo()),
      this.iconButton('book', t('faq'), () => this.showFaq()),
    );
    this.bar.append(group);
    if (!this.moneyEnabled) return;
    if (!this.me) {
      this.bar.append(
        el('button', {
          className: 'secondary small',
          textContent: t('signIn'),
          onclick: () => this.showAuth('login'),
        }),
        el('button', {
          className: 'primary small',
          textContent: t('createAccount'),
          onclick: () => this.showAuth('signup'),
        }),
      );
      return;
    }
    this.bar.append(
      el('span', {
        className: 'bal-chip',
        textContent: formatUsd(cents(BigInt(this.me.balanceCents))),
        title: t('balance', { value: formatUsd(cents(BigInt(this.me.balanceCents))) }),
      }),
      el('button', {
        className: 'primary small',
        textContent: t('wallet'),
        onclick: () => void this.showWallet(),
      }),
      this.iconButton('shield', t('security'), () => void this.security.show()),
      this.iconButton('logout', t('signOut'), () => {
        void (async () => {
          await api('/api/auth/logout', { method: 'POST', body: {} });
          await this.refresh();
          this.onIdentityChange();
        })();
      }),
    );
  }

  /** Sound, graphics, stats overlay and controls. Everything applies at once. */
  showSettings(): void {
    const s = getSettings();
    const volValue = el('span', { className: 'muted', textContent: `${s.volume}%` });
    const volume = el('input', {
      type: 'range',
      min: '0',
      max: '100',
      step: '5',
      value: String(s.volume),
      ariaLabel: t('volume'),
    });
    volume.oninput = () => {
      volValue.textContent = `${volume.value}%`;
      updateSettings({ volume: Number(volume.value) });
    };
    volume.onchange = () => previewVolume();
    const check = (label: string, on: boolean, set: (v: boolean) => void): HTMLLabelElement => {
      const box = el('input', { type: 'checkbox', checked: on });
      box.onchange = () => set(box.checked);
      return el('label', { className: 'check' }, box, ` ${label}`);
    };
    const sound = (k: keyof typeof s.sounds) => (v: boolean) =>
      updateSettings({ sounds: { ...getSettings().sounds, [k]: v } });
    const quality = el('select', { ariaLabel: t('graphics') });
    for (const [v, label] of [
      ['high', t('qualityHigh')],
      ['low', t('qualityLow')],
    ] as const) {
      quality.append(el('option', { value: v, textContent: label, selected: v === s.quality }));
    }
    quality.onchange = () => updateSettings({ quality: quality.value as Quality });
    const fps = el('select', { ariaLabel: t('fpsCap') });
    for (const [v, label] of [
      [0, t('fpsAuto')],
      [60, '60'],
      [30, t('fps30')],
    ] as const) {
      fps.append(el('option', { value: String(v), textContent: label, selected: v === s.fpsCap }));
    }
    fps.onchange = () => updateSettings({ fpsCap: Number(fps.value) as FpsCap });
    const mode = savedControlMode();
    const controls = el('select', { ariaLabel: t('controls') });
    for (const [v, label] of [
      ['auto', t('controlsAuto')],
      ['touch', t('controlsTouch')],
      ['mouse', t('controlsMouse')],
    ] as const) {
      controls.append(el('option', { value: v, textContent: label, selected: v === mode }));
    }
    controls.onchange = () => {
      localStorage.setItem('controls', controls.value);
      location.reload(); // controls are chosen at start-up
    };
    this.open(
      el(
        'div',
        { className: 'stack settings' },
        el('h2', { textContent: t('settings') }),
        el('h3', { textContent: t('sound') }),
        el('label', { className: 'setting-row' }, `${t('volume')} `, volume, volValue),
        check(t('soundCashout'), s.sounds.cashout, sound('cashout')),
        check(t('soundDeath'), s.sounds.death, sound('death')),
        check(t('soundCountdown'), s.sounds.countdown, sound('countdown')),
        check(t('soundPickup'), s.sounds.pickup, sound('pickup')),
        check(t('soundKill'), s.sounds.kill, sound('kill')),
        el('h3', { textContent: t('graphics') }),
        el('label', { className: 'setting-row' }, `${t('quality')} `, quality),
        el('label', { className: 'setting-row' }, `${t('fpsCap')} `, fps),
        check(t('showStats'), s.showStats, (v) => updateSettings({ showStats: v })),
        el('h3', { textContent: t('controls') }),
        el('label', { className: 'setting-row' }, `${t('controls')} `, controls),
        el('p', { className: 'muted', textContent: t('settingsLocal') }),
      ),
    );
  }

  /** "Total paid to players" under the lobby grid: polled every 30 s, counts up on change. */
  private startGlobalWinnings(): void {
    const box = document.getElementById('globalWinnings');
    if (!box) return;
    const amount = el('span', { className: 'amount' });
    box.replaceChildren(
      el('span', { className: 'label', textContent: t('globalWinnings') }),
      amount,
    );
    let shown = 0n;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const load = async (): Promise<void> => {
      const r = await api<{ playerWinningsCents: string }>('/api/stats/global');
      if (!r.ok) return;
      const target = BigInt(r.data.playerWinningsCents);
      if (target === 0n) return; // nothing paid out yet: show nothing rather than $0.00
      box.hidden = false;
      if (still || target <= shown) {
        shown = target;
        amount.textContent = formatUsd(cents(target));
        return;
      }
      // Count up over 0.8 s (display only; integer cents throughout).
      const from = shown;
      const start = performance.now();
      const tick = (now: number): void => {
        const k = Math.min(1, (now - start) / 800);
        const eased = 1 - (1 - k) ** 3;
        const v = from + ((target - from) * BigInt(Math.round(eased * 1000))) / 1000n;
        amount.textContent = formatUsd(cents(v));
        if (k < 1) requestAnimationFrame(tick);
      };
      shown = target;
      requestAnimationFrame(tick);
    };
    void load();
    window.setInterval(() => void load(), 30_000);
  }

  private opener: HTMLElement | null = null;

  /** Show a dialog: Escape or the X closes it, Tab stays inside, focus returns to the opener. */
  private open(...content: Node[]): void {
    const box = el('div', { className: 'panel modal-box' });
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const x = el('button', {
      className: 'icon-btn modal-x',
      ariaLabel: t('close'),
      title: t('close'),
    });
    x.textContent = '✕';
    x.onclick = () => this.close();
    box.append(x, ...content);
    if (this.modal.hidden && document.activeElement instanceof HTMLElement) {
      this.opener = document.activeElement;
    }
    this.modal.replaceChildren(box);
    this.modal.hidden = false;
    const first = box.querySelector<HTMLElement>(
      'input:not([type=hidden]), select, textarea, button:not(.modal-x)',
    );
    (first ?? x).focus();
  }

  close(): void {
    this.modal.hidden = true;
    this.modal.replaceChildren();
    this.opener?.focus();
    this.opener = null;
  }

  private trapKeys(e: KeyboardEvent): void {
    if (this.modal.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [
      ...this.modal.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea',
      ),
    ].filter((n) => n.offsetParent !== null);
    if (items.length === 0) return;
    const firstItem = items[0] as HTMLElement;
    const lastItem = items[items.length - 1] as HTMLElement;
    if (e.shiftKey && document.activeElement === firstItem) {
      e.preventDefault();
      lastItem.focus();
    } else if (!e.shiftKey && document.activeElement === lastItem) {
      e.preventDefault();
      firstItem.focus();
    }
  }

  private async loadTerms(): Promise<Terms> {
    this.terms ??= (await api<Terms>('/api/terms')).data;
    return this.terms;
  }

  // ---------------------------------------------------------------- auth
  private async showAuth(mode: 'signup' | 'login'): Promise<void> {
    const err = el('p', { className: 'error' });
    const email = el('input', { type: 'email', placeholder: t('email'), autocomplete: 'email' });
    const password = el('input', {
      type: 'password',
      placeholder: t('password'),
      autocomplete: mode === 'signup' ? 'new-password' : 'current-password',
    });
    const form = el('form', { className: 'stack' });
    form.append(el('h2', { textContent: mode === 'signup' ? t('createAccount') : t('signIn') }));
    if (await this.googleEnabled()) {
      form.append(
        el('button', {
          type: 'button',
          className: 'google',
          textContent: t('continueGoogle'),
          onclick: () => {
            location.href = '/api/auth/google/start';
          },
        }),
        el('p', { className: 'muted', textContent: t('orEmail') }),
      );
    }
    form.append(email, password);

    let name: HTMLInputElement | null = null;
    let age: HTMLInputElement | null = null;
    let accept: HTMLInputElement | null = null;
    if (mode === 'signup') {
      name = el('input', { placeholder: t('displayName'), maxLength: 16 });
      age = el('input', { type: 'checkbox' });
      accept = el('input', { type: 'checkbox' });
      form.append(
        name,
        el('label', { className: 'check' }, age, ` ${t('ageConfirm')}`),
        el('label', { className: 'check' }, accept, ` ${t('termsConfirm')}`),
        el('button', {
          type: 'button',
          className: 'link',
          textContent: t('viewTerms'),
          onclick: () => void this.showTerms(false),
        }),
      );
    }
    form.append(
      err,
      el('button', {
        type: 'submit',
        className: 'primary',
        textContent: mode === 'signup' ? t('createAccount') : t('signIn'),
      }),
    );
    if (mode === 'login') {
      form.append(
        el('button', {
          type: 'button',
          className: 'link',
          textContent: t('forgotPassword'),
          onclick: () => this.security.forgotPassword(email.value),
        }),
      );
    }
    form.append(
      el('button', {
        type: 'button',
        className: 'link',
        textContent: mode === 'signup' ? t('haveAccount') : t('needAccount'),
        onclick: () => void this.showAuth(mode === 'signup' ? 'login' : 'signup'),
      }),
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      err.textContent = '';
      let r: { ok: boolean; data: { message?: string; error?: string; needs2fa?: boolean } };
      if (mode === 'signup') {
        const terms = await this.loadTerms();
        r = await api('/api/auth/signup', {
          method: 'POST',
          body: {
            email: email.value,
            password: password.value,
            displayName: name?.value ?? '',
            ageConfirmed: age?.checked === true,
            termsAccepted: accept?.checked === true,
            termsVersion: terms.version,
            termsHash: terms.hash,
          },
        });
      } else {
        r = await api('/api/auth/login', {
          method: 'POST',
          body: { email: email.value, password: password.value },
        });
      }
      if (!r.ok) {
        err.textContent = r.data.message ?? r.data.error ?? 'Something went wrong.';
        return;
      }
      if (r.data.needs2fa) {
        this.security.twoFactorPrompt();
        return;
      }
      this.close();
      await this.refresh();
      this.onIdentityChange();
    };
    this.open(form);
  }

  /** Links from our emails (#verify=, #reset=, #address=), the Google 2FA step, and #terms. */
  async handleLinks(): Promise<void> {
    if (location.hash === '#terms') {
      history.replaceState(null, '', location.pathname + location.search);
      await this.showTerms(false);
      return;
    }
    await this.security.handleLinks();
  }

  private async showTerms(requireAcceptance: boolean): Promise<void> {
    const terms = await this.loadTerms();
    const body = el('pre', { className: 'terms', textContent: terms.markdown });
    const nodes: Node[] = [];
    if (requireAcceptance)
      nodes.push(el('p', { className: 'error', textContent: t('termsUpdated') }));
    nodes.push(body);
    if (requireAcceptance) {
      nodes.push(
        el('button', {
          className: 'primary',
          textContent: t('accept'),
          onclick: async () => {
            await api('/api/terms/accept', {
              method: 'POST',
              body: { version: terms.version, hash: terms.hash, accepted: true },
            });
            this.close();
            await this.refresh();
          },
        }),
      );
    }
    this.open(...nodes);
  }

  /** Deposit call to action (e.g. from the practice death screen). */
  openDeposit(): void {
    if (this.me) void this.showWallet();
    else void this.showAuth('signup');
  }

  // -------------------------------------------------------------- wallet
  private async showWallet(): Promise<void> {
    if (isInAppBrowser()) {
      const copyBtn = el('button', {
        className: 'primary',
        textContent: t('copyLink'),
        onclick: async () => {
          await navigator.clipboard.writeText(location.href);
          copyBtn.textContent = t('copied');
        },
      });
      this.open(
        el('h2', { textContent: t('inAppTitle') }),
        el('p', { textContent: t('inAppBody') }),
        copyBtn,
      );
      return;
    }
    const r = await api<DepositInfo>('/api/wallet/deposit');
    if (!r.ok) return;
    const d = r.data;
    const addr = el('code', { className: 'addr', textContent: d.address });
    const copyBtn = el('button', {
      className: 'primary',
      textContent: t('copy'),
      onclick: async () => {
        await navigator.clipboard.writeText(d.address);
        copyBtn.textContent = t('copied');
      },
    });
    const nodes: Node[] = [
      el('h2', { textContent: t('depositTitle') }),
      el('p', { textContent: t('depositNetwork', { cluster: d.cluster }) }),
      addr,
    ];
    if (isTouch()) {
      // Mobile: Solana Pay deep link plus wallet buttons.
      const here = encodeURIComponent(location.href);
      nodes.push(
        el(
          'div',
          { className: 'row' },
          el('a', {
            className: 'button primary',
            href: d.solanaPayUri,
            textContent: t('openWallet'),
          }),
          el('a', {
            className: 'button',
            href: `https://phantom.app/ul/browse/${here}?ref=${here}`,
            textContent: t('openPhantom'),
          }),
          el('a', {
            className: 'button',
            href: `https://solflare.com/ul/v1/browse/${here}?ref=${here}`,
            textContent: t('openSolflare'),
          }),
        ),
      );
    } else {
      // Desktop: QR of the Solana Pay URI.
      const qr = qrcode(0, 'M');
      qr.addData(d.solanaPayUri);
      qr.make();
      const img = el('div', { className: 'qr' });
      img.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
      nodes.push(img);
    }
    nodes.push(
      copyBtn,
      // The required grey fee line under the deposit button.
      el('p', { className: 'fee-line', textContent: t('depositFeeLine') }),
      el('p', { className: 'muted', textContent: t('depositMin', { min: d.minDepositDisplay }) }),
      el('p', { className: 'muted', textContent: t('depositCredit') }),
    );
    const hist =
      await api<{ signature: string; amount: string; status: string; usdCents: string | null }[]>(
        '/api/wallet/deposits',
      );
    const list = el('ul', { className: 'history' });
    if (!hist.ok || hist.data.length === 0)
      list.append(el('li', { className: 'muted', textContent: t('noDeposits') }));
    else
      for (const h of hist.data) {
        const status =
          h.status === 'credited'
            ? t('statusCredited')
            : h.status === 'pending_price'
              ? t('statusPendingPrice')
              : t('statusBelowMinimum');
        const value = h.usdCents ? ` → ${formatUsd(cents(BigInt(h.usdCents)))}` : '';
        list.append(el('li', { textContent: `${h.amount}${value} · ${status}` }));
      }
    nodes.push(el('h3', { textContent: t('depositHistory') }), list);
    nodes.push(...(await this.withdrawSection()));
    this.open(...nodes);
  }

  private async withdrawSection(): Promise<Node[]> {
    const amount = el('input', { placeholder: t('withdrawAmount'), inputMode: 'decimal' });
    const msg = el('p', { className: 'muted' });
    // Account safety: saved addresses only, a 2FA code when it is on, and the pause after changes.
    const sec = await api<SecuritySummary>('/api/security');
    const s = sec.ok ? sec.data : null;
    const holds = s?.securityHolds === true;
    // Amount helpers: a slider over the balance and MAX (display only; the server checks).
    const balance = BigInt(this.me?.balanceCents ?? '0');
    const show = (c: bigint): string =>
      `${(c / 100n).toString()}.${(c % 100n).toString().padStart(2, '0')}`;
    const slider = el('input', {
      type: 'range',
      min: '0',
      max: '100',
      step: '1',
      value: '0',
      ariaLabel: t('withdrawAmount'),
    });
    const pct = el('span', { className: 'muted', textContent: '0%' });
    slider.oninput = () => {
      amount.value = show((balance * BigInt(slider.value)) / 100n);
      pct.textContent = `${slider.value}%`;
      resetConfirm();
    };
    const maxBtn = el('button', {
      type: 'button',
      className: 'secondary small',
      textContent: t('max'),
      onclick: () => {
        amount.value = show(balance);
        slider.value = '100';
        pct.textContent = '100%';
        resetConfirm();
      },
    });

    // Where the money goes: a saved, ready address (with holds on), else a typed address.
    let destination: () => string;
    const destNodes: Node[] = [];
    let blocked = false;
    if (holds && s) {
      const ready = s.addresses.filter((a) => a.status === 'ready');
      const select = el('select', { ariaLabel: t('wdSendTo') });
      for (const a of s.addresses) {
        const name = a.label ? `${a.label} · ${short(a.address)}` : short(a.address);
        select.append(
          el('option', {
            value: a.address,
            disabled: a.status !== 'ready',
            textContent: a.status === 'ready' ? name : `${name} · ${addressStatus(a)}`,
          }),
        );
      }
      if (ready[0]) select.value = ready[0].address;
      select.onchange = () => resetConfirm();
      destination = () => select.value;
      if (!s.emailVerified)
        destNodes.push(
          el('p', { className: 'muted', textContent: t('verifyBanner', { email: s.email }) }),
        );
      if (s.withdrawalsFrozenUntil) {
        blocked = true;
        destNodes.push(
          el('p', {
            className: 'notice-box',
            textContent: t('secFrozen', {
              when: new Date(s.withdrawalsFrozenUntil).toLocaleString(),
            }),
          }),
        );
      }
      if (ready.length === 0) {
        blocked = true;
        // Say what is actually in the way: no address yet, the email link, or the hold.
        const held = s.addresses
          .filter((a) => a.status === 'on_hold')
          .sort((a, b) => a.usableAfter.localeCompare(b.usableAfter))[0];
        const text = held
          ? t('wdWaitHold', { when: new Date(held.usableAfter).toLocaleString() })
          : s.addresses.length > 0
            ? t('wdWaitEmail')
            : t('wdNoAddress', { hours: String(s.addressHoldHours) });
        destNodes.push(el('p', { className: 'notice-box', textContent: text }));
      }
      if (s.addresses.length > 0)
        destNodes.push(el('label', { className: 'setting-row' }, `${t('wdSendTo')} `, select));
      destNodes.push(
        el('button', {
          type: 'button',
          className: 'link',
          textContent: t('wdManage'),
          onclick: () => void this.security.show('addresses'),
        }),
      );
    } else {
      const address = el('input', {
        placeholder: t('withdrawAddress'),
        autocomplete: 'off',
        spellcheck: false,
      });
      const pasteBtn = el('button', {
        type: 'button',
        className: 'secondary small',
        textContent: t('paste'),
        onclick: async () => {
          try {
            address.value = (await navigator.clipboard.readText()).trim();
            resetConfirm();
          } catch {
            msg.textContent = t('pasteFailed');
          }
        },
      });
      address.oninput = () => resetConfirm();
      destination = () => address.value.trim();
      destNodes.push(el('div', { className: 'amount-row' }, address, pasteBtn));
    }
    const code =
      holds && s?.twoFactor
        ? el('input', {
            placeholder: t('wdCode'),
            inputMode: 'numeric',
            autocomplete: 'one-time-code',
            maxLength: 8,
          })
        : null;

    let confirming = false;
    const resetConfirm = (): void => {
      if (!confirming) return;
      confirming = false;
      submit.textContent = t('withdrawButton');
    };
    amount.oninput = resetConfirm;
    /** "12.34" -> 1234n; null when not a positive amount with at most 2 decimals. */
    const toCents = (v: string): bigint | null => {
      const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(v.trim());
      if (!m) return null;
      const c = BigInt(m[1] as string) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
      return c > 0n ? c : null;
    };
    // One key per form: a double click or a retry after a network error cannot pay twice.
    let clientKey = crypto.randomUUID();
    const submit = el('button', {
      type: 'submit',
      className: 'primary',
      textContent: t('withdrawButton'),
      disabled: blocked,
    });
    const form = el(
      'form',
      { className: 'stack withdraw' },
      el('h3', { textContent: t('withdrawTitle') }),
      el('div', { className: 'amount-row' }, amount, maxBtn),
      el('div', { className: 'slider-row' }, slider, pct),
      ...destNodes,
      ...(code ? [code] : []),
      submit,
      el('p', { className: 'fee-line', textContent: t('withdrawNote') }),
      msg,
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const c = toCents(amount.value);
      if (c === null) {
        msg.textContent = t('wd_invalid_amount');
        return;
      }
      const to = destination();
      if (!confirming) {
        // Sending is final: show exactly what will happen, then ask for a second click.
        confirming = true;
        submit.textContent = t('withdrawConfirm');
        msg.textContent = t('withdrawConfirmMsg', { amount: formatUsd(cents(c)), to: short(to) });
        return;
      }
      confirming = false;
      submit.textContent = t('withdrawButton');
      submit.disabled = true;
      const r = await api<{ error?: string }>('/api/wallet/withdraw', {
        method: 'POST',
        body: {
          amountCents: c.toString(),
          toAddress: to,
          clientKey,
          ...(code ? { code: code.value.trim() } : {}),
        },
      });
      submit.disabled = false;
      if (!r.ok) {
        msg.textContent = t(`wd_${r.data.error ?? 'invalid_key'}` as CopyKey);
        if (code && (r.data.error === 'bad_code' || r.data.error === 'code_required')) code.focus();
        return;
      }
      msg.textContent = t('withdrawQueued');
      clientKey = crypto.randomUUID();
      amount.value = '';
      if (code) code.value = '';
      await this.refresh();
    };
    const hist =
      await api<{ amountCents: string; status: string; signature: string | null; at: string }[]>(
        '/api/wallet/withdrawals',
      );
    const list = el('ul', { className: 'history' });
    for (const h of hist.ok ? hist.data : []) {
      const sig = h.signature ? ` · ${h.signature.slice(0, 10)}…` : '';
      list.append(
        el('li', { textContent: `${formatUsd(cents(BigInt(h.amountCents)))} · ${h.status}${sig}` }),
      );
    }
    return [form, el('h3', { textContent: t('withdrawHistory') }), list];
  }

  private async showPayouts(): Promise<void> {
    const r = await api<{ sol: string; signature: string; at: string }[]>('/api/payouts');
    const list = el('ul', { className: 'history' });
    if (!r.ok || r.data.length === 0)
      list.append(el('li', { className: 'muted', textContent: t('noPayouts') }));
    for (const p of r.ok ? r.data : []) {
      const sol = formatSol(lamports(BigInt(p.sol)));
      list.append(
        el(
          'li',
          {},
          `${new Date(p.at).toLocaleString()} · ${sol} · `,
          el('code', { textContent: p.signature, title: p.signature }),
        ),
      );
    }
    this.open(el('h2', { textContent: t('payouts') }), list);
  }

  // ------------------------------------------------ leaderboard & levels
  private boardTable(b: Board, limit: number): HTMLElement {
    if (b.rows.length === 0) return el('p', { className: 'muted', textContent: t('noWinners') });
    const table = el('table', { className: 'board' });
    for (const row of b.rows.slice(0, limit)) {
      table.append(
        el(
          'tr',
          { className: row.name === this.me?.displayName ? 'me' : '' },
          el('td', { className: 'rank', textContent: String(row.rank) }),
          el(
            'td',
            {},
            el('button', {
              className: 'link',
              textContent: row.name,
              onclick: () => void this.showProfile(row.name),
            }),
            ` · ${t('levelShort', { level: String(levelOf(row.xp).level) })}`,
          ),
          el('td', {
            className: 'money',
            textContent: formatUsd(cents(BigInt(row.winningsCents))),
          }),
        ),
      );
    }
    return table;
  }

  /** Fill the lobby: identity and level, leaderboard, wallet, skin preview, Discord. */
  private async renderLobbyExtras(): Promise<void> {
    const $ = (id: string): HTMLElement | null => document.getElementById(id);
    const boardCard = $('boardCard');
    const walletCard = $('walletCard');
    const shopCard = $('shopCard');
    const levelBox = $('levelBox');
    const extras = $('lobbyExtras');
    const guestName = $('name');
    const nameBox = $('identityName');
    const badge = $('lvlBadge');
    if (!boardCard || !walletCard || !shopCard || !levelBox || !extras) return;
    if (!guestName || !nameBox || !badge) return;
    const me = this.moneyEnabled ? this.me : null;

    // Identity: signed-in players use their account name (editable inline); guests type one.
    guestName.hidden = me !== null;
    nameBox.hidden = me === null;
    const lv = levelOf(me?.xp ?? 0);
    badge.textContent = String(lv.level);
    if (me) this.renderIdentity(nameBox, me);
    const fill = el('div');
    fill.style.width = `${Math.round((100 * lv.into) / Math.max(1, lv.span))}%`;
    levelBox.replaceChildren(
      el(
        'div',
        { className: 'xp' },
        el(
          'div',
          { className: 'labels' },
          el('b', { textContent: t('levelShort', { level: String(lv.level) }) }),
          el('span', {
            textContent: t('xpProgress', { into: String(lv.into), span: String(lv.span) }),
          }),
          el('span', { textContent: t('levelShort', { level: String(lv.level + 1) }) }),
        ),
        el('div', { className: 'track' }, fill),
        ...((): HTMLElement[] => {
          const next = nextLevelReward(lv.level);
          return next
            ? [
                el('div', {
                  className: 'next-reward',
                  textContent: t('nextReward', {
                    level: String(next.unlockLevel),
                    reward: next.name,
                  }),
                }),
              ]
            : [];
        })(),
      ),
    );

    // Leaderboard (public).
    const board = this.moneyEnabled ? await api<Board>('/api/leaderboard?period=all') : null;
    const rows = board?.ok ? board.data.rows.slice(0, 5) : [];
    const players = board?.ok ? board.data.players : 0;
    boardCard.replaceChildren(
      el(
        'h2',
        { className: 'card-title' },
        el('span', { className: 'ct' }, icon('trophy'), t('leaderboard')),
        ...(players >= 100
          ? [
              el('span', {
                className: 'chip',
                textContent: t('players', { n: players.toLocaleString('en') }),
              }),
            ]
          : []),
      ),
      ...(rows.length === 0
        ? [el('p', { className: 'empty', textContent: t('noWinners') })]
        : rows.map((row) =>
            el(
              'div',
              { className: row.name === me?.displayName ? 'board-row me' : 'board-row' },
              el('span', { className: 'rank', textContent: String(row.rank) }),
              el('button', {
                className: 'who link',
                textContent: row.name,
                onclick: () => void this.showProfile(row.name),
              }),
              el('span', {
                className: 'chip',
                textContent: t('levelShort', { level: String(levelOf(row.xp).level) }),
              }),
              el('span', {
                className: 'amt',
                textContent: formatUsd(cents(BigInt(row.winningsCents))),
              }),
            ),
          )),
      el('button', {
        className: 'secondary wide',
        textContent: t('viewLeaderboard'),
        disabled: !this.moneyEnabled,
        onclick: () => void this.showLeaderboard('all'),
      }),
    );

    const statsCard = $('statsCard');
    if (statsCard) {
      statsCard.hidden = me === null;
      if (me) {
        const stat = (label: string, value: string): HTMLElement =>
          el(
            'div',
            { className: 'mini-stat' },
            el('b', { textContent: value }),
            el('span', { textContent: label }),
          );
        statsCard.replaceChildren(
          el(
            'h2',
            { className: 'card-title' },
            el('span', { className: 'ct' }, icon('signal'), t('yourStats')),
          ),
          el(
            'div',
            { className: 'mini-stats' },
            stat(t('statGames'), String(me.gamesPlayed)),
            stat(t('statKills'), String(me.kills)),
            stat(t('statCashouts'), String(me.cashouts)),
          ),
        );
      }
    }
    const friendsCard = $('friendsCard');
    if (friendsCard) {
      friendsCard.hidden = me === null;
      if (me) void this.renderFriends(friendsCard);
    }
    const howCard = $('howCard');
    if (howCard && howCard.childElementCount === 0) {
      const step = (n: string, title: CopyKey, body: CopyKey): HTMLElement =>
        el(
          'li',
          {},
          el('span', { className: 'n', textContent: n }),
          el('span', {}, el('b', { textContent: t(title) }), t(body)),
        );
      howCard.replaceChildren(
        el(
          'h2',
          { className: 'card-title' },
          el('span', { className: 'ct' }, icon('help'), t('howItWorks')),
        ),
        el(
          'ol',
          { className: 'steps' },
          step('1', 'step1Title', 'step1Body'),
          step('2', 'step2Title', 'step2Body'),
          step('3', 'step3Title', 'step3Body'),
        ),
      );
    }

    // Wallet and appearance need the money side.
    walletCard.hidden = !this.moneyEnabled;
    shopCard.hidden = !this.moneyEnabled;
    if (this.moneyEnabled) {
      walletCard.replaceChildren(...(await this.walletCardContent(me)));
      await this.renderShopCard(shopCard, me);
    }

    const lobby = this.moneyEnabled ? await api<{ discordUrl: string | null }>('/api/lobby') : null;
    extras.replaceChildren(
      ...(lobby?.ok && lobby.data.discordUrl
        ? [
            el('a', {
              className: 'button discord',
              href: lobby.data.discordUrl,
              target: '_blank',
              rel: 'noopener',
              textContent: t('discord'),
            }),
          ]
        : []),
    );
  }

  private friendsTimer: number | null = null;

  /** Friends card: online dots, requests to accept, and adding by exact name. */
  private async renderFriends(card: HTMLElement): Promise<void> {
    const r = await api<{
      friends: { name: string; online: boolean }[];
      incoming: string[];
      outgoing: string[];
    }>('/api/friends');
    if (!r.ok) return;
    const { friends, incoming, outgoing } = r.data;
    const msg = el('p', { className: 'muted small-msg' });
    const input = el('input', {
      placeholder: t('friendName'),
      maxLength: 16,
      ariaLabel: t('friendName'),
    });
    const add = async (): Promise<void> => {
      const name = input.value.trim();
      if (!name) return;
      const res = await api<{ result?: string; error?: string }>('/api/friends/request', {
        method: 'POST',
        body: { name },
      });
      msg.textContent = t(
        `friend_${res.ok ? (res.data.result ?? 'requested') : (res.data.error ?? 'not_found')}` as CopyKey,
        {
          name,
        },
      );
      if (res.ok) {
        input.value = '';
        await this.renderFriends(card);
        card.querySelector('.small-msg')?.replaceWith(msg);
      }
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') void add();
    };
    const act = (
      label: string,
      path: string,
      name: string,
      cls = 'secondary small',
    ): HTMLButtonElement =>
      el('button', {
        className: cls,
        textContent: label,
        onclick: async () => {
          await api(path, { method: 'POST', body: { name } });
          await this.renderFriends(card);
        },
      });
    const online = friends.filter((f) => f.online).length;
    card.replaceChildren(
      el(
        'h2',
        { className: 'card-title' },
        el('span', { className: 'ct' }, icon('users'), t('friends')),
        el('span', {
          className: 'chip',
          textContent: t('friendsOnline', { n: String(online), total: String(friends.length) }),
        }),
      ),
      ...incoming.map((name) =>
        el(
          'div',
          { className: 'friend-row request' },
          el('span', { className: 'who', textContent: t('friendWants', { name }) }),
          act(t('accept'), '/api/friends/accept', name, 'primary small'),
          act(t('decline'), '/api/friends/remove', name),
        ),
      ),
      ...(friends.length === 0 && incoming.length === 0
        ? [el('p', { className: 'empty', textContent: t('noFriends') })]
        : []),
      ...friends.map((f) =>
        el(
          'div',
          { className: 'friend-row' },
          el('span', {
            className: f.online ? 'dot on' : 'dot',
            title: f.online ? t('online') : t('offline'),
          }),
          el('button', {
            className: 'who link',
            textContent: f.name,
            onclick: () => void this.showProfile(f.name),
          }),
          el('span', { className: 'muted', textContent: f.online ? t('online') : t('offline') }),
        ),
      ),
      ...outgoing.map((name) =>
        el(
          'div',
          { className: 'friend-row' },
          el('span', { className: 'who muted', textContent: t('friendRequested', { name }) }),
          act(t('cancel'), '/api/friends/remove', name),
        ),
      ),
      el(
        'div',
        { className: 'amount-row add-friend' },
        input,
        el('button', {
          className: 'secondary small',
          textContent: t('addFriend'),
          onclick: () => void add(),
        }),
      ),
      msg,
    );
    // Keep online dots fresh while the lobby is open.
    this.friendsTimer ??= window.setInterval(() => {
      if (!card.hidden && !card.closest('[hidden]')) void this.renderFriends(card);
    }, 30_000);
  }

  /** A player's public profile, with Add friend when signed in. */
  async showProfile(name: string): Promise<void> {
    const r = await api<{
      name: string;
      level: number;
      gamesPlayed: number;
      kills: number;
      cashouts: number;
      winningsCents: string;
      memberSince: string;
    }>(`/api/players/${encodeURIComponent(name)}`);
    if (!r.ok) {
      this.open(
        el('h2', { textContent: name }),
        el('p', { className: 'muted', textContent: t('profileHidden') }),
      );
      return;
    }
    const p = r.data;
    const stat = (label: string, value: string, cls = ''): HTMLElement =>
      el(
        'div',
        { className: 'mini-stat' },
        el('b', { className: cls, textContent: value }),
        el('span', { textContent: label }),
      );
    const msg = el('p', { className: 'muted' });
    const isMe = this.me?.displayName.toLowerCase() === p.name.toLowerCase();
    // What we already are to each other decides the button.
    let relation: 'friend' | 'incoming' | 'outgoing' | 'none' = 'none';
    if (this.me && !isMe) {
      const f = await api<{ friends: { name: string }[]; incoming: string[]; outgoing: string[] }>(
        '/api/friends',
      );
      const same = (n: string): boolean => n.toLowerCase() === p.name.toLowerCase();
      if (f.ok) {
        if (f.data.friends.some((x) => same(x.name))) relation = 'friend';
        else if (f.data.incoming.some(same)) relation = 'incoming';
        else if (f.data.outgoing.some(same)) relation = 'outgoing';
      }
    }
    const done = async (): Promise<void> => {
      await this.showProfile(p.name);
      void this.renderLobbyExtras();
    };
    const relButton =
      relation === 'friend'
        ? el('button', {
            className: 'secondary',
            textContent: t('removeFriend'),
            onclick: async () => {
              await api('/api/friends/remove', { method: 'POST', body: { name: p.name } });
              await done();
            },
          })
        : relation === 'incoming'
          ? el('button', {
              className: 'primary',
              textContent: t('accept'),
              onclick: async () => {
                await api('/api/friends/accept', { method: 'POST', body: { name: p.name } });
                await done();
              },
            })
          : relation === 'outgoing'
            ? el('button', {
                className: 'secondary',
                textContent: t('requestSent'),
                disabled: true,
              })
            : null;
    const addBtn =
      this.me && !isMe && relButton
        ? [relButton]
        : this.me && !isMe
          ? [
              el('button', {
                className: 'primary',
                textContent: t('addFriend'),
                onclick: async () => {
                  const res = await api<{ result?: string; error?: string }>(
                    '/api/friends/request',
                    {
                      method: 'POST',
                      body: { name: p.name },
                    },
                  );
                  msg.textContent = t(
                    `friend_${res.ok ? (res.data.result ?? 'requested') : (res.data.error ?? 'not_found')}` as CopyKey,
                    { name: p.name },
                  );
                  void this.renderLobbyExtras();
                },
              }),
            ]
          : [];
    this.open(
      el(
        'div',
        { className: 'profile-head' },
        el('div', { className: 'lvl-badge', textContent: String(p.level) }),
        el('h2', { textContent: p.name }),
      ),
      el('p', {
        className: 'muted',
        textContent: t('memberSince', {
          date: new Date(p.memberSince).toLocaleDateString('en', {
            month: 'long',
            year: 'numeric',
          }),
        }),
      }),
      el(
        'div',
        { className: 'mini-stats four' },
        stat(t('statGames'), String(p.gamesPlayed)),
        stat(t('statKills'), String(p.kills)),
        stat(t('statCashouts'), String(p.cashouts)),
        stat(t('statWinnings'), formatUsd(cents(BigInt(p.winningsCents))), 'gold'),
      ),
      ...addBtn,
      msg,
    );
  }

  /** Account name with an inline edit (Enter saves, Escape cancels). */
  private renderIdentity(box: HTMLElement, me: Me): void {
    const edit = el('button', { className: 'link', textContent: '✎', title: t('editName') });
    box.replaceChildren(el('span', { textContent: me.displayName }), edit);
    edit.onclick = () => {
      const input = el('input', { value: me.displayName, maxLength: 16, ariaLabel: t('editName') });
      const err = el('span', { className: 'error' });
      const save = async (): Promise<void> => {
        const r = await api<{ message?: string }>('/api/me/name', {
          method: 'POST',
          body: { displayName: input.value },
        });
        if (!r.ok) {
          err.textContent = r.data.message ?? t('editNameFailed');
          return;
        }
        await this.refresh();
        this.onIdentityChange(); // reconnect so the new name is used in game
      };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') void save();
        if (e.key === 'Escape') this.renderIdentity(box, me);
      };
      box.replaceChildren(
        input,
        el('button', {
          className: 'link',
          textContent: '✓',
          title: t('save'),
          onclick: () => void save(),
        }),
        err,
      );
      input.focus();
      input.select();
    };
  }

  private async walletCardContent(me: Me | null): Promise<Node[]> {
    const usd = cents(BigInt(me?.balanceCents ?? '0'));
    const reserves = await api<{ priceMicroUsd: string | null }>('/api/reserves');
    const price =
      reserves.ok && reserves.data.priceMicroUsd
        ? microUsdPerSol(BigInt(reserves.data.priceMicroUsd))
        : null;
    const copy = el('button', {
      className: 'link',
      textContent: t('copyAddress'),
      onclick: async () => {
        const d = await api<{ address: string }>('/api/wallet/deposit');
        if (d.ok) {
          await navigator.clipboard.writeText(d.data.address);
          copy.textContent = t('copied');
        }
      },
    });
    const actions = me
      ? el(
          'span',
          { className: 'actions' },
          copy,
          el('button', {
            className: 'link',
            textContent: t('refreshBalance'),
            onclick: () => void this.refresh(),
          }),
        )
      : el('span');
    return [
      el(
        'h2',
        { className: 'card-title' },
        el('span', { className: 'ct' }, icon('wallet'), t('wallet')),
        actions,
      ),
      el('div', { className: 'wallet-big', textContent: formatUsd(usd) }),
      el('div', {
        className: 'wallet-sol',
        textContent: price ? formatSolShort(centsToLamportsFloor(usd, price)) : '—',
      }),
      me
        ? el(
            'div',
            { className: 'two' },
            el('button', {
              className: 'secondary',
              textContent: t('addFunds'),
              onclick: () => void this.showWallet(),
            }),
            el('button', {
              className: 'primary',
              textContent: t('withdrawShort'),
              onclick: () => void this.showWallet(),
            }),
          )
        : el('button', {
            className: 'primary wide',
            textContent: t('signInToDeposit'),
            onclick: () => this.showAuth('signup'),
          }),
      el('p', { className: 'fee-line', textContent: t('lobbyFeeLine') }),
    ];
  }

  private previewCanvas: HTMLCanvasElement | null = null;
  private previewSkin = 0;

  /** Live preview of the equipped skin, drawn with the game renderer itself. */
  private async renderShopCard(card: HTMLElement, me: Me | null): Promise<void> {
    if (me) {
      const r = await api<{ equipped: string }>('/api/cosmetics');
      this.previewSkin = r.ok ? (skinById(r.data.equipped)?.wireId ?? 0) : 0;
    } else {
      this.previewSkin = 0;
    }
    if (!this.previewCanvas) {
      const canvas = el('canvas', { className: 'skin-preview' });
      this.previewCanvas = canvas;
      card.replaceChildren(
        el(
          'h2',
          { className: 'card-title' },
          el('span', { className: 'ct' }, icon('palette'), t('appearance')),
        ),
        canvas,
        el('button', {
          className: 'secondary wide',
          textContent: t('changeAppearance'),
          onclick: () => (this.me ? void this.showSkins() : this.showAuth('signup')),
        }),
      );
      requestAnimationFrame(() => {
        const renderer = new Renderer(canvas);
        const loop = (now: number): void => {
          if (canvas.isConnected && canvas.offsetParent !== null) {
            renderer.drawPreview(this.previewSkin, now);
          }
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      });
    }
  }

  private providers: Promise<{ google: boolean }> | null = null;
  private async googleEnabled(): Promise<boolean> {
    this.providers ??= api<{ google: boolean }>('/api/auth/providers').then((r) =>
      r.ok ? r.data : { google: false },
    );
    return (await this.providers).google;
  }

  /** First Google sign-in: finish signup with name, 18+ and Terms. */
  async maybeCompleteGoogle(): Promise<void> {
    const params = new URLSearchParams(location.search);
    if (params.get('auth') === 'failed') window.alert(t('googleFailed'));
    if (params.get('complete') !== 'google') return;
    history.replaceState(null, '', location.pathname);
    const p = await api<{ email: string; name: string }>('/api/auth/google/pending');
    if (!p.ok) return;
    const err = el('p', { className: 'error' });
    const name = el('input', { placeholder: t('displayName'), maxLength: 16, value: p.data.name });
    const age = el('input', { type: 'checkbox' });
    const accept = el('input', { type: 'checkbox' });
    const form = el(
      'form',
      { className: 'stack' },
      el('h2', { textContent: t('finishSignup') }),
      el('p', { className: 'muted', textContent: p.data.email }),
      name,
      el('label', { className: 'check' }, age, ` ${t('ageConfirm')}`),
      el('label', { className: 'check' }, accept, ` ${t('termsConfirm')}`),
      el('button', {
        type: 'button',
        className: 'link',
        textContent: t('viewTerms'),
        onclick: () => void this.showTerms(false),
      }),
      err,
      el('button', { type: 'submit', className: 'primary', textContent: t('createAccount') }),
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const terms = await this.loadTerms();
      const r = await api<{ message?: string; error?: string }>('/api/auth/google/complete', {
        method: 'POST',
        body: {
          displayName: name.value,
          ageConfirmed: age.checked,
          termsAccepted: accept.checked,
          termsVersion: terms.version,
          termsHash: terms.hash,
        },
      });
      if (!r.ok) {
        err.textContent = r.data.message ?? r.data.error ?? 'Something went wrong.';
        return;
      }
      this.close();
      await this.refresh();
      this.onIdentityChange();
    };
    this.open(form);
  }

  private async showLeaderboard(period: 'all' | 'week'): Promise<void> {
    const r = await api<Board>(`/api/leaderboard?period=${period}`);
    if (!r.ok) return;
    const tabs = el(
      'div',
      { className: 'row' },
      el('button', {
        className: period === 'all' ? 'primary small' : 'secondary small',
        textContent: t('periodAll'),
        onclick: () => void this.showLeaderboard('all'),
      }),
      el('button', {
        className: period === 'week' ? 'primary small' : 'secondary small',
        textContent: t('periodWeek'),
        onclick: () => void this.showLeaderboard('week'),
      }),
    );
    const nodes: Node[] = [
      el('h2', { textContent: t('leaderboard') }),
      tabs,
      this.boardTable(r.data, 20),
      el('p', { className: 'muted', textContent: t('boardNote') }),
    ];
    if (this.me) {
      const box = el('input', { type: 'checkbox', checked: this.me.showOnLeaderboard });
      box.onchange = async () => {
        await api('/api/me/settings', { method: 'POST', body: { showOnLeaderboard: box.checked } });
        await this.refresh();
      };
      nodes.push(el('label', { className: 'check' }, box, ` ${t('showOnBoard')}`));
    }
    this.open(...nodes);
  }

  // --------------------------------------------------------------- skins
  private async showSkins(): Promise<void> {
    const r = await api<{
      skins: {
        id: string;
        name: string;
        priceCents: string;
        owned: boolean;
        unlockLevel: number | null;
      }[];
      equipped: string;
    }>('/api/cosmetics');
    if (!r.ok) return;
    const msg = el('p', { className: 'error' });
    const list = el('div', { className: 'skin-grid' });
    const previews: { canvas: HTMLCanvasElement; wire: number }[] = [];
    for (const s of r.data.skins) {
      const price = BigInt(s.priceCents);
      const equipped = s.id === r.data.equipped;
      const locked = s.unlockLevel !== null && !s.owned;
      const label = equipped
        ? t('skinEquipped')
        : s.owned
          ? t('skinEquip')
          : locked
            ? t('skinUnlockAt', { level: String(s.unlockLevel) })
            : t('skinBuy', { price: formatUsd(cents(price)) });
      // Buying spends balance and cannot be undone: the first click asks to confirm.
      let confirming = false;
      const btn = el('button', {
        className: s.owned || locked ? 'secondary small' : 'primary small',
        textContent: label,
        disabled: equipped || locked,
        onclick: async () => {
          if (!s.owned && !confirming) {
            confirming = true;
            btn.textContent = t('skinConfirm', { price: formatUsd(cents(price)) });
            return;
          }
          const path = s.owned ? '/api/cosmetics/equip' : '/api/cosmetics/buy';
          const res = await api<{ error?: string }>(path, {
            method: 'POST',
            body: { skinId: s.id },
          });
          if (!res.ok) {
            msg.textContent = t(`skinErr_${res.data.error ?? 'unknown_skin'}` as CopyKey);
            return;
          }
          if (!s.owned)
            await api('/api/cosmetics/equip', { method: 'POST', body: { skinId: s.id } });
          await this.refresh();
          this.onIdentityChange(); // reconnect so the new skin is used from the next spawn
          void this.showSkins();
        },
      });
      const priceText =
        s.unlockLevel !== null
          ? t('levelShort', { level: String(s.unlockLevel) })
          : price === 0n
            ? t('skinFree')
            : formatUsd(cents(price));
      const canvas = el('canvas', { className: 'skin-card-preview' });
      previews.push({ canvas, wire: skinById(s.id)?.wireId ?? 0 });
      list.append(
        el(
          'div',
          { className: equipped ? 'skin-card on' : locked ? 'skin-card locked' : 'skin-card' },
          canvas,
          el(
            'div',
            { className: 'skin-card-meta' },
            el('b', { textContent: s.name }),
            el('span', {
              className: price === 0n || s.owned ? 'muted' : 'gold',
              textContent: s.owned && price > 0n ? t('skinOwned') : priceText,
            }),
          ),
          btn,
        ),
      );
    }
    this.open(
      el('h2', { textContent: t('skinsTitle') }),
      el('p', { className: 'muted', textContent: t('skinsNote') }),
      list,
      msg,
    );
    // Live previews drawn by the game renderer; they stop when the dialog closes.
    requestAnimationFrame(() => {
      const items = previews.map((p) => ({ ...p, renderer: new Renderer(p.canvas) }));
      const loop = (now: number): void => {
        if (!items[0]?.canvas.isConnected) return;
        for (const it of items) it.renderer.drawPreview(it.wire, now);
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
  }

  // ------------------------------------------------------ how-to / FAQ
  private showHowTo(): void {
    const ol = el('ol', { className: 'how' });
    for (const k of ['how1', 'how2', 'how3', 'how4', 'how5'] as const)
      ol.append(el('li', { textContent: t(k) }));
    this.open(el('h2', { textContent: t('howToPlay') }), ol);
  }

  private showFaq(): void {
    const item = (q: Parameters<typeof t>[0], a: Parameters<typeof t>[0]): HTMLElement =>
      el('details', {}, el('summary', { textContent: t(q) }), el('p', { textContent: t(a) }));
    // The fee item sits near the bottom, collapsed, as specified.
    this.open(
      el('h2', { textContent: t('faq') }),
      item('faqLegitQ', 'faqLegitA'),
      item('faqOutageQ', 'faqOutageA'),
      item('faqFeeQ', 'faqFeeA'),
      item('faqModsQ', 'faqModsA'),
    );
  }

  // --------------------------------------------------------- trust footer
  /** Fee, fair play and status pages: linked from every lobby footer. */
  private trustLinks(): HTMLElement {
    return el(
      'nav',
      { className: 'trust-links', ariaLabel: t('pgNavLabel') },
      el('a', { href: '/fees', textContent: t('pgTrustFee') }),
      el('a', { href: '/fair-play', textContent: t('pgTrustFair') }),
      el('a', { href: '/status', textContent: t('pgTrustStatus') }),
    );
  }

  private async renderFooter(): Promise<void> {
    const footer = document.querySelector('footer');
    if (!footer) return;
    if (!this.moneyEnabled) {
      footer.prepend(this.trustLinks());
      return;
    }
    const trust = await api<{
      company: string | null;
      address: string | null;
      hotWalletAddress: string;
      cluster: string;
    }>('/api/trust');
    const reserves = await api<{ ratioBps: string | null }>('/api/reserves');
    if (!trust.ok) {
      footer.prepend(this.trustLinks());
      return;
    }
    const ratio =
      reserves.data.ratioBps === null ? 'n/a' : (Number(reserves.data.ratioBps) / 10000).toFixed(2);
    footer.replaceChildren(
      this.trustLinks(),
      // The operator line appears once COMPANY_NAME and COMPANY_ADDRESS are configured.
      trust.data.company && trust.data.address
        ? `${trust.data.company}, ${trust.data.address} · `
        : '',
      el('button', {
        className: 'link',
        textContent: t('terms'),
        onclick: () => void this.showTerms(false),
      }),
      ' · ',
      el('button', {
        className: 'link',
        textContent: t('payouts'),
        onclick: () => void this.showPayouts(),
      }),
      ` · ${t('reservesRatio', { ratio })} · ${t('hotWallet')} `,
      el('code', {
        textContent: `${trust.data.hotWalletAddress.slice(0, 6)}…${trust.data.hotWalletAddress.slice(-4)}`,
        title: trust.data.hotWalletAddress,
      }),
      trust.data.cluster === 'devnet' ? ` · ${t('practiceFooter')}` : '',
    );
  }
}
