/**
 * Cashout control: button (and Q on desktop) that starts a 3-second countdown;
 * pressing again cancels, with a 1-second re-click cooldown. The button shows
 * what the player would RECEIVE (net of the fee); the label on the snake shows
 * the gross carried value. All amounts are decided by the server; this is a
 * display estimate using the same published rule.
 */
import {
  CASHOUT_TICKS,
  MIN_CASHOUT,
  TIERS,
  TICK_MS,
  bpsOf,
  cents,
  formatUsd,
  type ServerControl,
  type Tier,
  type UsdCents,
} from '@arena/shared';
import { t } from './copy/index.js';
import type { CopyKey } from './copy/en.js';

type Send = (m: { t: 'cashout'; amountCents?: string } | { t: 'cashoutCancel' }) => void;

export function estimateNet(carried: UsdCents, tier: Tier): UsdCents {
  const pct = bpsOf(carried, tier.rakeBps);
  const rake = pct < tier.rakeCap ? pct : tier.rakeCap;
  return cents(carried - rake);
}

export class CashoutUi {
  private readonly btn: HTMLButtonElement;
  private readonly toast: HTMLDivElement;
  private tier: Tier = TIERS.usd1;
  private paid = false;
  /** Practice: the countdown works exactly as in paid play, but pays nothing. */
  private practice = false;
  private endsAtTick: number | null = null;
  private cooldownUntilTick = 0;
  /** Set by spawned/died/cashedOut messages. */
  private alive = false;
  /** Whether the latest snapshot contains our snake (per frame; never latched). */
  private visible = false;
  private carried: UsdCents = cents(0n);
  private serverTick = 0;
  /** Called when the balance may have changed (cashout, refund). */
  onBalanceChange: () => void = () => {};

  constructor(
    private readonly send: Send,
    /** Touch devices have no Q key: the button says "Hold to cash out". */
    private readonly touch = false,
  ) {
    this.btn = document.createElement('button');
    this.btn.className = 'cashout primary';
    this.btn.hidden = true;
    // Hold to cash out: press starts the 3 s countdown, releasing early cancels it.
    const down = (e: Event): void => {
      e.preventDefault();
      e.stopPropagation();
      this.press();
    };
    const up = (e: Event): void => {
      e.stopPropagation();
      this.release();
    };
    this.btn.addEventListener('pointerdown', down);
    this.btn.addEventListener('pointerup', up);
    this.btn.addEventListener('pointerleave', up);
    this.btn.addEventListener('pointercancel', up);
    this.btn.addEventListener('touchstart', down, { passive: false });
    this.btn.addEventListener('touchend', up);
    this.toast = document.createElement('div');
    this.toast.className = 'toast';
    this.toast.hidden = true;
    document.body.append(this.btn, this.toast);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyQ' && !e.repeat && !(e.target instanceof HTMLInputElement)) this.press();
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyQ') this.release();
    });
    window.addEventListener('blur', () => this.release());
  }

  private holding = false;

  private press(): void {
    if (this.holding || !this.alive || !this.visible || !(this.paid || this.practice)) return;
    if (this.endsAtTick !== null) return;
    this.holding = true;
    this.send({ t: 'cashout' });
  }

  /** Letting go before the countdown completes cancels it (server applies the 1 s cooldown). */
  private release(): void {
    if (!this.holding) return;
    this.holding = false;
    if (this.endsAtTick !== null) this.send({ t: 'cashoutCancel' });
  }

  private show(msg: string, ms = 3500): void {
    this.toast.textContent = msg;
    this.toast.hidden = false;
    window.setTimeout(() => {
      this.toast.hidden = true;
    }, ms);
  }

  handle(m: ServerControl): void {
    switch (m.t) {
      case 'arena':
        this.tier = TIERS[m.tier as Tier['id']] ?? TIERS.usd1;
        this.paid = m.paid;
        this.practice = m.practice;
        break;
      case 'spawned':
        this.alive = true;
        this.endsAtTick = null;
        this.onBalanceChange(); // the stake was just debited
        break;
      case 'died':
        this.alive = false;
        this.endsAtTick = null;
        break;
      case 'cashoutStarted':
        this.endsAtTick = m.endsAtTick;
        break;
      case 'cashoutCancelled':
        this.endsAtTick = null;
        this.cooldownUntilTick = m.cooldownUntilTick;
        break;
      case 'cashoutRejected':
        this.endsAtTick = null;
        this.show(t(`cashoutReject_${m.reason}` as CopyKey));
        break;
      case 'cashedOut':
        this.endsAtTick = null;
        if (m.remainingCents === '0') {
          // Full cashout: the end-of-run panel shows the summary.
          this.alive = false;
          this.onBalanceChange();
          break;
        }
        this.show(
          t('cashedOutMsg', {
            net: formatUsd(cents(BigInt(m.netCents))),
            gross: formatUsd(cents(BigInt(m.grossCents))),
            rake: formatUsd(cents(BigInt(m.rakeCents))),
          }),
          6000,
        );
        this.onBalanceChange();
        break;
      case 'refunded':
        this.alive = false;
        this.endsAtTick = null;
        this.show(t('refundedMsg', { value: formatUsd(cents(BigInt(m.cents))) }), 8000);
        this.onBalanceChange();
        break;
      case 'entryRejected':
        this.show(t(`entryReject_${m.reason}` as CopyKey), 6000);
        break;
      default:
        break;
    }
  }

  /** Per frame: own carried value and the latest server tick. */
  update(carried: UsdCents, serverTick: number, alive: boolean): void {
    this.carried = carried;
    this.serverTick = serverTick;
    this.visible = alive;
    this.btn.hidden = !((this.paid || this.practice) && this.alive && this.visible);
    if (this.btn.hidden) return;
    if (this.endsAtTick !== null) {
      const left = Math.max(0, this.endsAtTick - this.serverTick);
      const secs = ((left * TICK_MS) / 1000).toFixed(1);
      this.btn.textContent = t('cashoutCounting', { secs });
      this.btn.classList.add('counting');
      this.btn.style.setProperty('--progress', String(1 - left / CASHOUT_TICKS));
      return;
    }
    this.btn.classList.remove('counting');
    if (this.serverTick < this.cooldownUntilTick) {
      this.btn.textContent = t('cashoutCooldown');
      return;
    }
    if (this.carried < MIN_CASHOUT) {
      this.btn.textContent = t('cashoutMin');
      return;
    }
    // Net, not gross: what the player actually receives.
    const net = formatUsd(estimateNet(this.carried, this.tier));
    const key: CopyKey = this.practice
      ? this.touch
        ? 'cashoutButtonPracticeTouch'
        : 'cashoutButtonPractice'
      : this.touch
        ? 'cashoutButtonTouch'
        : 'cashoutButton';
    this.btn.textContent = t(key, { net });
  }
}
