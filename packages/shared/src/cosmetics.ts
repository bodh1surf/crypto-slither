/**
 * Cosmetic skins. Purely visual: no skin changes size, speed, hitbox or value
 * (no pay-to-win). Bought once with account balance, kept forever.
 *
 * PRICES ARE PLACEHOLDERS chosen for development. The owner sets real prices
 * here (see DECISIONS.md). Changing a price never affects skins already owned.
 */
import { cents, type UsdCents } from './money.js';

export interface Skin {
  /** Stable id, stored in the database and sent on the wire as `wireId`. */
  id: string;
  wireId: number;
  name: string;
  priceCents: UsdCents;
  /** Body and stripe hues (degrees) and the stripe period in segments (0 = solid). */
  hueA: number;
  hueB: number;
  stripe: number;
  /**
   * Level reward: owned automatically from this level up (derived from XP, never random,
   * never sold). Cosmetic only, like every skin.
   */
  unlockLevel?: number;
}

export const SKINS: readonly Skin[] = [
  {
    id: 'classic',
    wireId: 0,
    name: 'Classic',
    priceCents: cents(0n),
    hueA: -1,
    hueB: -1,
    stripe: 0,
  },
  { id: 'mint', wireId: 1, name: 'Mint', priceCents: cents(0n), hueA: 150, hueB: 150, stripe: 0 },
  { id: 'ember', wireId: 2, name: 'Ember', priceCents: cents(99n), hueA: 18, hueB: 48, stripe: 3 },
  {
    id: 'glacier',
    wireId: 3,
    name: 'Glacier',
    priceCents: cents(99n),
    hueA: 195,
    hueB: 220,
    stripe: 4,
  },
  {
    id: 'royal',
    wireId: 4,
    name: 'Royal',
    priceCents: cents(199n),
    hueA: 275,
    hueB: 48,
    stripe: 2,
  },
  {
    id: 'toxic',
    wireId: 5,
    name: 'Toxic',
    priceCents: cents(199n),
    hueA: 95,
    hueB: 300,
    stripe: 3,
  },
  {
    id: 'gold-rush',
    wireId: 6,
    name: 'Gold Rush',
    priceCents: cents(299n),
    hueA: 45,
    hueB: 30,
    stripe: 2,
  },
  // Level rewards. PLACEHOLDER levels and designs until the owner decides (DECISIONS.md).
  {
    id: 'amethyst',
    wireId: 7,
    name: 'Amethyst',
    priceCents: cents(0n),
    hueA: 268,
    hueB: 300,
    stripe: 3,
    unlockLevel: 3,
  },
  {
    id: 'aurora',
    wireId: 8,
    name: 'Aurora',
    priceCents: cents(0n),
    hueA: 185,
    hueB: 265,
    stripe: 4,
    unlockLevel: 6,
  },
  {
    id: 'nebula',
    wireId: 9,
    name: 'Nebula',
    priceCents: cents(0n),
    hueA: 320,
    hueB: 225,
    stripe: 2,
    unlockLevel: 10,
  },
] as const;

/** Free for everyone: no price and no level requirement. */
export function isFreeSkin(s: Skin): boolean {
  return s.priceCents === 0n && s.unlockLevel === undefined;
}

/** The next level reward above `level`, if any. */
export function nextLevelReward(level: number): Skin | undefined {
  return SKINS.filter((s) => s.unlockLevel !== undefined && s.unlockLevel > level).sort(
    (a, b) => (a.unlockLevel ?? 0) - (b.unlockLevel ?? 0),
  )[0];
}

export const DEFAULT_SKIN = 'classic';

export function skinById(id: string): Skin | undefined {
  return SKINS.find((s) => s.id === id);
}

export function skinByWire(wireId: number): Skin {
  return SKINS.find((s) => s.wireId === wireId) ?? (SKINS[0] as Skin);
}
