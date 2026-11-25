/**
 * Account bar, sign-up/sign-in, Terms, wallet (deposit), how-to-play, FAQ
 * and trust footer. Plain DOM; every string comes from copy/en.ts.
 */
import qrcode from 'qrcode-generator';
import { cents, formatSol, formatUsd, lamports } from '@arena/shared';
import { t } from './copy/index.js';
import type { CopyKey } from './copy/en.js';
import { savedControlMode } from './touch.js';

interface Me {
  accountId: string;
  displayName: string;
  balanceCents: string;
  needsTermsAcceptance: boolean;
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

async function api<T>(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    credentials: 'same-origin',
    headers: init?.body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) e.append(c);
  return e;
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

  constructor(private readonly moneyEnabled: boolean) {
    document.body.append(this.bar, this.modal);
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) this.close();
    });
    void this.renderFooter();
  }

  async refresh(): Promise<void> {
    if (!this.moneyEnabled) {
      this.renderBar();
      return;
    }
    const r = await api<Me>('/api/me');
    this.me = r.ok ? r.data : null;
    this.renderBar();
    if (this.me?.needsTermsAcceptance) void this.showTerms(true);
  }

  private renderBar(): void {
    this.bar.replaceChildren();
    const how = el('button', {
      className: 'link',
      textContent: t('howToPlay'),
      onclick: () => this.showHowTo(),
    });
    const faq = el('button', {
      className: 'link',
      textContent: t('faq'),
      onclick: () => this.showFaq(),
    });
    const mode = savedControlMode();
    const controls = el('select', { className: 'controls', title: t('controls') });
    const modes = [
      ['auto', t('controlsAuto')],
      ['touch', t('controlsTouch')],
      ['mouse', t('controlsMouse')],
    ] as const;
    for (const [v, label] of modes) {
      controls.append(
        el('option', { value: v, textContent: `${t('controls')}: ${label}`, selected: v === mode }),
      );
    }
    controls.onchange = () => {
      localStorage.setItem('controls', controls.value);
      location.reload(); // controls are chosen at start-up
    };
    this.bar.append(how, faq, controls);
    if (!this.moneyEnabled) return;
    if (!this.me) {
      this.bar.append(
        el('button', {
          className: 'link',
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
      el('span', { className: 'who', textContent: this.me.displayName }),
      el('span', {
        className: 'bal',
        textContent: t('balance', { value: formatUsd(cents(BigInt(this.me.balanceCents))) }),
      }),
      el('button', {
        className: 'link',
        textContent: t('skins'),
        onclick: () => void this.showSkins(),
      }),
      el('button', {
        className: 'primary small',
        textContent: t('wallet'),
        onclick: () => void this.showWallet(),
      }),
      el('button', {
        className: 'link',
        textContent: t('signOut'),
        onclick: async () => {
          await api('/api/auth/logout', { method: 'POST', body: {} });
          await this.refresh();
          this.onIdentityChange();
        },
      }),
    );
  }

  private open(...content: Node[]): void {
    const box = el('div', { className: 'panel modal-box' });
    box.append(
      ...content,
      el('button', {
        className: 'link close',
        textContent: t('close'),
        onclick: () => this.close(),
      }),
    );
    this.modal.replaceChildren(box);
    this.modal.hidden = false;
  }

  close(): void {
    this.modal.hidden = true;
    this.modal.replaceChildren();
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
    form.append(
      el('h2', { textContent: mode === 'signup' ? t('createAccount') : t('signIn') }),
      email,
      password,
    );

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
      let r: { ok: boolean; data: { message?: string; error?: string } };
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
      this.close();
      await this.refresh();
      this.onIdentityChange();
    };
    this.open(form);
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
    const address = el('input', {
      placeholder: t('withdrawAddress'),
      autocomplete: 'off',
      spellcheck: false,
    });
    const msg = el('p', { className: 'muted' });
    // One key per form: a double click or a retry after a network error cannot pay twice.
    let clientKey = crypto.randomUUID();
    const submit = el('button', {
      type: 'submit',
      className: 'primary',
      textContent: t('withdrawButton'),
    });
    const form = el(
      'form',
      { className: 'stack withdraw' },
      el('h3', { textContent: t('withdrawTitle') }),
      amount,
      address,
      submit,
      el('p', { className: 'fee-line', textContent: t('withdrawNote') }),
      msg,
    );
    form.onsubmit = async (e) => {
      e.preventDefault();
      const c = Math.round(Number(amount.value) * 100);
      if (!Number.isInteger(c) || c <= 0) {
        msg.textContent = t('wd_invalid_amount');
        return;
      }
      submit.disabled = true;
      const r = await api<{ error?: string }>('/api/wallet/withdraw', {
        method: 'POST',
        body: { amountCents: String(c), toAddress: address.value.trim(), clientKey },
      });
      submit.disabled = false;
      if (!r.ok) {
        msg.textContent = t(`wd_${r.data.error ?? 'invalid_key'}` as CopyKey);
        return;
      }
      msg.textContent = t('withdrawQueued');
      clientKey = crypto.randomUUID();
      amount.value = '';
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

  // --------------------------------------------------------------- skins
  private async showSkins(): Promise<void> {
    const r = await api<{
      skins: { id: string; name: string; priceCents: string; owned: boolean }[];
      equipped: string;
    }>('/api/cosmetics');
    if (!r.ok) return;
    const msg = el('p', { className: 'error' });
    const list = el('div', { className: 'stack' });
    for (const s of r.data.skins) {
      const price = BigInt(s.priceCents);
      const equipped = s.id === r.data.equipped;
      const label = equipped
        ? t('skinEquipped')
        : s.owned
          ? t('skinEquip')
          : t('skinBuy', { price: formatUsd(cents(price)) });
      const btn = el('button', {
        className: s.owned ? 'secondary' : 'primary',
        textContent: label,
        disabled: equipped,
        onclick: async () => {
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
      const priceText = price === 0n ? t('skinFree') : formatUsd(cents(price));
      list.append(
        el(
          'div',
          { className: 'row' },
          el('span', { textContent: `${s.name} · ${priceText}` }),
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
  private async renderFooter(): Promise<void> {
    const footer = document.querySelector('footer');
    if (!footer || !this.moneyEnabled) return;
    const trust = await api<{
      company: string;
      address: string;
      hotWalletAddress: string;
      cluster: string;
    }>('/api/trust');
    const reserves = await api<{ ratioBps: string | null }>('/api/reserves');
    if (!trust.ok) return;
    const ratio =
      reserves.data.ratioBps === null ? 'n/a' : (Number(reserves.data.ratioBps) / 10000).toFixed(2);
    footer.replaceChildren(
      `${trust.data.company}, ${trust.data.address} · `,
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
