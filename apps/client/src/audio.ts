/**
 * Minimal synthesized sound effects. Browsers block audio until a user
 * gesture, so the AudioContext is created on the first pointer or key press.
 * Volume and which sounds play come from the player's settings.
 */
import { getSettings } from './settings.js';

let ctx: AudioContext | null = null;

export function unlockAudioOnFirstGesture(): void {
  const unlock = (): void => {
    if (!ctx) {
      try {
        ctx = new AudioContext();
      } catch {
        ctx = null;
      }
    }
    void ctx?.resume();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    window.removeEventListener('touchstart', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  window.addEventListener('touchstart', unlock);
}

function tone(freq: number, ms: number, type: OscillatorType, gain = 0.06, slideTo?: number): void {
  if (!ctx || ctx.state !== 'running') return;
  const level = (gain * getSettings().volume) / 100;
  if (level <= 0) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + ms / 1000);
  g.gain.value = level;
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + ms / 1000);
  o.connect(g).connect(ctx.destination);
  o.start();
  o.stop(ctx.currentTime + ms / 1000);
}

/** A sample of the current volume, played when the slider moves. */
export function previewVolume(): void {
  tone(660, 90, 'triangle');
}

export const sfx = {
  cashout: (): void => {
    if (!getSettings().sounds.cashout) return;
    tone(660, 120, 'triangle');
    setTimeout(() => tone(990, 180, 'triangle'), 110);
  },
  death: (): void => {
    if (getSettings().sounds.death) tone(220, 400, 'sawtooth', 0.05, 60);
  },
  countdownTick: (): void => {
    if (getSettings().sounds.countdown) tone(880, 50, 'square', 0.025);
  },
  /** Gold collected: a short bright chime, throttled so a pile of orbs is not a buzz. */
  pickup: (): void => {
    if (!getSettings().sounds.pickup) return;
    const now = performance.now();
    if (now - lastPickup < 90) return;
    lastPickup = now;
    tone(1320, 70, 'sine', 0.035, 1760);
  },
  /** You killed a snake. */
  kill: (): void => {
    if (!getSettings().sounds.kill) return;
    tone(392, 110, 'triangle', 0.05);
    setTimeout(() => tone(587, 160, 'triangle', 0.05), 90);
  },
};
let lastPickup = 0;
