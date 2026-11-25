/**
 * Minimal synthesized sound effects. Browsers block audio until a user
 * gesture, so the AudioContext is created on the first pointer or key press.
 */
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
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + ms / 1000);
  g.gain.value = gain;
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + ms / 1000);
  o.connect(g).connect(ctx.destination);
  o.start();
  o.stop(ctx.currentTime + ms / 1000);
}

export const sfx = {
  cashout: (): void => {
    tone(660, 120, 'triangle');
    setTimeout(() => tone(990, 180, 'triangle'), 110);
  },
  death: (): void => tone(220, 400, 'sawtooth', 0.05, 60),
  countdownTick: (): void => tone(880, 50, 'square', 0.025),
};
