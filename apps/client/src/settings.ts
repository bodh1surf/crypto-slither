/**
 * Player settings, kept in this browser only (localStorage). Changes apply at once;
 * listeners are told about every change.
 */
export type Quality = 'high' | 'low';

export interface Settings {
  /** Master volume, 0-100. */
  volume: number;
  sounds: { cashout: boolean; death: boolean; countdown: boolean };
  /** 'low' draws fewer effects at a lower resolution, for slower devices. */
  quality: Quality;
  /** Connection and performance numbers in the bottom-left corner. */
  showStats: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  volume: 70,
  sounds: { cashout: true, death: true, countdown: true },
  quality: 'high',
  showStats: false,
};

const KEY = 'settings';

/** Parse stored settings, falling back to the default for anything missing or invalid. */
export function parseSettings(raw: string | null): Settings {
  let v: unknown;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    v = null;
  }
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const s = (typeof o['sounds'] === 'object' && o['sounds'] !== null ? o['sounds'] : {}) as Record<
    string,
    unknown
  >;
  const bool = (x: unknown, d: boolean): boolean => (typeof x === 'boolean' ? x : d);
  const vol = typeof o['volume'] === 'number' && Number.isFinite(o['volume']) ? o['volume'] : NaN;
  return {
    volume: Number.isNaN(vol)
      ? DEFAULT_SETTINGS.volume
      : Math.round(Math.max(0, Math.min(100, vol))),
    sounds: {
      cashout: bool(s['cashout'], DEFAULT_SETTINGS.sounds.cashout),
      death: bool(s['death'], DEFAULT_SETTINGS.sounds.death),
      countdown: bool(s['countdown'], DEFAULT_SETTINGS.sounds.countdown),
    },
    quality: o['quality'] === 'low' ? 'low' : 'high',
    showStats: bool(o['showStats'], DEFAULT_SETTINGS.showStats),
  };
}

const storage = (): Storage | null => (typeof localStorage === 'undefined' ? null : localStorage);

let current: Settings = parseSettings(storage()?.getItem(KEY) ?? null);
const listeners = new Set<(s: Settings) => void>();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = parseSettings(JSON.stringify({ ...current, ...patch }));
  storage()?.setItem(KEY, JSON.stringify(current));
  for (const f of listeners) f(current);
}

/** Call `f` now and on every change. */
export function onSettings(f: (s: Settings) => void): void {
  listeners.add(f);
  f(current);
}
