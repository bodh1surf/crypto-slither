/**
 * Touch controls:
 *  - floating joystick anywhere on the left two-thirds, anchored where the
 *    thumb lands; its direction is the steering angle
 *  - boost button bottom-right; the cashout button sits above it so it can be
 *    tapped without lifting the steering thumb
 * Large hit areas and labels. Selection: matchMedia('(pointer: coarse)') plus
 * touch support, with a manual override saved in settings (never a forced
 * choice screen).
 */

export type ControlMode = 'auto' | 'touch' | 'mouse';

export function savedControlMode(): ControlMode {
  const v = localStorage.getItem('controls');
  return v === 'touch' || v === 'mouse' ? v : 'auto';
}

export function useTouch(mode: ControlMode = savedControlMode()): boolean {
  if (mode !== 'auto') return mode === 'touch';
  return (
    window.matchMedia('(pointer: coarse)').matches &&
    ('ontouchstart' in window || navigator.maxTouchPoints > 0)
  );
}

export class TouchInput {
  angle = 0;
  boost = false;
  readonly zoom = 0.9;
  private stickId: number | null = null;
  private ox = 0;
  private oy = 0;
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  readonly boostBtn: HTMLButtonElement;

  constructor(surface: HTMLElement, boostLabel: string) {
    this.base = document.createElement('div');
    this.base.className = 'joy-base';
    this.base.hidden = true;
    this.knob = document.createElement('div');
    this.knob.className = 'joy-knob';
    this.base.append(this.knob);
    this.boostBtn = document.createElement('button');
    this.boostBtn.className = 'boost-btn';
    this.boostBtn.textContent = boostLabel;
    document.body.append(this.base, this.boostBtn);

    surface.addEventListener(
      'touchstart',
      (e) => {
        for (const t of Array.from(e.changedTouches)) {
          if (this.stickId === null && t.clientX < window.innerWidth * (2 / 3)) {
            this.stickId = t.identifier;
            this.ox = t.clientX;
            this.oy = t.clientY;
            this.base.style.left = `${t.clientX}px`;
            this.base.style.top = `${t.clientY}px`;
            this.knob.style.transform = 'translate(-50%, -50%)';
            this.base.hidden = false;
          }
        }
        e.preventDefault();
      },
      { passive: false },
    );
    surface.addEventListener(
      'touchmove',
      (e) => {
        for (const t of Array.from(e.changedTouches)) {
          if (t.identifier !== this.stickId) continue;
          const dx = t.clientX - this.ox;
          const dy = t.clientY - this.oy;
          if (Math.hypot(dx, dy) > 6) this.angle = Math.atan2(dy, dx);
          const d = Math.min(50, Math.hypot(dx, dy));
          const a = Math.atan2(dy, dx);
          this.knob.style.transform = `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d}px))`;
        }
        e.preventDefault();
      },
      { passive: false },
    );
    const end = (e: TouchEvent): void => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === this.stickId) {
          this.stickId = null;
          this.base.hidden = true;
        }
      }
    };
    surface.addEventListener('touchend', end);
    surface.addEventListener('touchcancel', end);

    const press = (on: boolean) => (e: Event) => {
      this.boost = on;
      e.preventDefault();
    };
    this.boostBtn.addEventListener('touchstart', press(true), { passive: false });
    this.boostBtn.addEventListener('touchend', press(false));
    this.boostBtn.addEventListener('touchcancel', press(false));
  }

  setVisible(on: boolean): void {
    this.boostBtn.hidden = !on;
    if (!on) this.base.hidden = true;
  }
}
