/**
 * Designed sound effects, synthesized in the browser (no audio files to load).
 *
 * Everything runs through one chain: voices -> master gain (the volume setting)
 * -> a gentle compressor -> out, with a short generated reverb on a send so
 * sounds sit in a space instead of beeping in a vacuum. Browsers block audio
 * until a user gesture, so the context is created on the first press.
 */
import { getSettings } from './settings.js';

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let reverbSend: GainNode | null = null;

function build(c: AudioContext): void {
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.ratio.value = 4;
  comp.attack.value = 0.003;
  comp.release.value = 0.2;
  master = c.createGain();
  master.connect(comp).connect(c.destination);
  // A short, soft room: decaying noise, generated once (deterministic: no Math.random).
  const len = Math.floor(c.sampleRate * 0.9);
  const ir = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let seed = 0x9e3779b9 ^ (ch * 0x85ebca6b);
    for (let i = 0; i < len; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const noise = ((seed >>> 0) / 0xffffffff) * 2 - 1;
      d[i] = noise * (1 - i / len) ** 3;
    }
  }
  const verb = c.createConvolver();
  verb.buffer = ir;
  reverbSend = c.createGain();
  reverbSend.gain.value = 0.18;
  reverbSend.connect(verb).connect(master);
  applyVolume();
}

function applyVolume(): void {
  if (master) master.gain.value = (getSettings().volume / 100) * 0.9;
}

export function unlockAudioOnFirstGesture(): void {
  const unlock = (): void => {
    if (!ctx) {
      try {
        ctx = new AudioContext();
        build(ctx);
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

const ready = (): AudioContext | null => {
  if (!ctx || ctx.state !== 'running' || !master) return null;
  applyVolume();
  return getSettings().volume > 0 ? ctx : null;
};

interface Voice {
  type: OscillatorType;
  freq: number;
  /** Seconds after now. */
  at?: number;
  dur: number;
  gain: number;
  slideTo?: number;
  /** FM: modulator ratio and depth (bell / metallic tones). */
  fm?: { ratio: number; depth: number };
  reverb?: number;
}

/** One enveloped voice: fast attack, exponential decay. */
function voice(v: Voice): void {
  const c = ready();
  if (!c || !master) return;
  const t0 = c.currentTime + (v.at ?? 0);
  const o = c.createOscillator();
  o.type = v.type;
  o.frequency.setValueAtTime(v.freq, t0);
  if (v.slideTo) o.frequency.exponentialRampToValueAtTime(v.slideTo, t0 + v.dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(v.gain, t0 + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + v.dur);
  if (v.fm) {
    const m = c.createOscillator();
    const mg = c.createGain();
    m.frequency.setValueAtTime(v.freq * v.fm.ratio, t0);
    mg.gain.setValueAtTime(v.freq * v.fm.depth, t0);
    mg.gain.exponentialRampToValueAtTime(1, t0 + v.dur);
    m.connect(mg).connect(o.frequency);
    m.start(t0);
    m.stop(t0 + v.dur);
  }
  o.connect(g).connect(master);
  if (reverbSend && (v.reverb ?? 0) > 0) {
    const s = c.createGain();
    s.gain.value = v.reverb ?? 0;
    g.connect(s).connect(reverbSend);
  }
  o.start(t0);
  o.stop(t0 + v.dur + 0.02);
}

/** Filtered noise burst (whooshes, clicks, impacts). */
function noise(opts: {
  at?: number;
  dur: number;
  gain: number;
  freq: number;
  freqTo?: number;
  q?: number;
  type?: BiquadFilterType;
}): void {
  const c = ready();
  if (!c || !master) return;
  const t0 = c.currentTime + (opts.at ?? 0);
  const len = Math.max(1, Math.floor(c.sampleRate * opts.dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  let seed = 0x2545f491;
  for (let i = 0; i < len; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    d[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
  }
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = opts.type ?? 'bandpass';
  f.Q.value = opts.q ?? 1.2;
  f.frequency.setValueAtTime(opts.freq, t0);
  if (opts.freqTo) f.frequency.exponentialRampToValueAtTime(opts.freqTo, t0 + opts.dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(opts.gain, t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
  src.connect(f).connect(g).connect(master);
  src.start(t0);
  src.stop(t0 + opts.dur + 0.02);
}

/** A sample of the current volume, played when the slider moves. */
export function previewVolume(): void {
  chime(0);
}

/** Bell-like chime; `step` raises the pitch along a pentatonic scale (pickup streaks). */
function chime(step: number): void {
  const scale = [0, 2, 4, 7, 9, 12, 14, 16];
  const semis = scale[Math.min(step, scale.length - 1)] ?? 0;
  const f = 1046.5 * 2 ** (semis / 12); // from C6
  voice({
    type: 'sine',
    freq: f,
    dur: 0.32,
    gain: 0.07,
    fm: { ratio: 3.5, depth: 0.9 },
    reverb: 0.5,
  });
  voice({ type: 'sine', freq: f * 2, dur: 0.12, gain: 0.02 });
}

let lastPickup = 0;
let streak = 0;

export const sfx = {
  /** Cash-out complete: a rising arpeggio with a register-like shimmer and a soft low thump. */
  cashout: (): void => {
    if (!getSettings().sounds.cashout) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) =>
      voice({
        type: 'sine',
        freq: f,
        at: i * 0.07,
        dur: 0.5,
        gain: 0.07,
        fm: { ratio: 2, depth: 0.6 },
        reverb: 0.6,
      }),
    );
    noise({ at: 0.22, dur: 0.35, gain: 0.05, freq: 7000, q: 0.7, type: 'highpass' });
    voice({ type: 'sine', freq: 110, dur: 0.25, gain: 0.12, slideTo: 60 });
  },
  /** Death: a downward filtered sweep over a low hit. */
  death: (): void => {
    if (!getSettings().sounds.death) return;
    noise({ dur: 0.55, gain: 0.12, freq: 2400, freqTo: 180, q: 2.5 });
    voice({ type: 'triangle', freq: 220, dur: 0.5, gain: 0.07, slideTo: 55 });
    voice({ type: 'sine', freq: 70, dur: 0.3, gain: 0.14, slideTo: 40 });
  },
  /** Cash-out countdown: a soft wooden tick. */
  countdownTick: (): void => {
    if (!getSettings().sounds.countdown) return;
    noise({ dur: 0.05, gain: 0.08, freq: 2200, q: 6 });
    voice({ type: 'sine', freq: 880, dur: 0.06, gain: 0.025 });
  },
  /** Gold collected. Quick pickups in a row climb the scale; throttled so a pile is not a buzz. */
  pickup: (): void => {
    if (!getSettings().sounds.pickup) return;
    const now = performance.now();
    if (now - lastPickup < 80) return;
    streak = now - lastPickup < 700 ? streak + 1 : 0;
    lastPickup = now;
    chime(streak);
  },
  /** You killed a snake: a punchy thud with a bright sparkle on top. */
  kill: (): void => {
    if (!getSettings().sounds.kill) return;
    voice({ type: 'sine', freq: 140, dur: 0.22, gain: 0.18, slideTo: 48 });
    noise({ dur: 0.08, gain: 0.1, freq: 900, q: 1.5 });
    voice({
      type: 'sine',
      freq: 1567.98,
      at: 0.06,
      dur: 0.35,
      gain: 0.05,
      fm: { ratio: 3, depth: 0.8 },
      reverb: 0.5,
    });
  },
  /** Small UI click for buttons. */
  click: (): void => {
    noise({ dur: 0.03, gain: 0.04, freq: 3500, q: 4 });
  },
};
