import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseSettings } from '../src/settings.js';

describe('settings', () => {
  it('fall back to the defaults when nothing or junk is stored', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{not json')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('42')).toEqual(DEFAULT_SETTINGS);
  });

  it('keep valid values and repair invalid ones field by field', () => {
    const s = parseSettings(
      JSON.stringify({
        volume: 250,
        sounds: { death: false, cashout: 'yes' },
        quality: 'low',
        showStats: 1,
      }),
    );
    expect(s).toEqual({
      volume: 100, // clamped
      sounds: { cashout: true, death: false, countdown: true, pickup: true, kill: true },
      quality: 'low',
      showStats: false,
      fpsCap: 0,
    });
    expect(parseSettings(JSON.stringify({ fpsCap: 30 })).fpsCap).toBe(30);
    expect(parseSettings(JSON.stringify({ fpsCap: 144 })).fpsCap).toBe(0);
    expect(parseSettings(JSON.stringify({ volume: -5, quality: 'ultra' }))).toMatchObject({
      volume: 0,
      quality: 'high',
    });
  });
});
