/**
 * Feature flags. Everything not launched defaults to off (see config.ts).
 * Read flags through this module so they can be audited in one place.
 */
import type { Config } from './config.js';

export interface Flags {
  mainnet: boolean;
  tier5: boolean;
  tier100: boolean;
  stablecoins: boolean;
  membership: boolean;
  privateLobbies: boolean;
  tournaments: boolean;
  practiceArena: boolean;
  responsibleLimits: boolean;
  battleRoyale: boolean;
  partialCashout: boolean;
}

export function flagsFrom(c: Config): Flags {
  return {
    mainnet: c.FLAG_MAINNET,
    tier5: c.FLAG_TIER_5,
    tier100: c.FLAG_TIER_100,
    stablecoins: c.FLAG_STABLECOINS,
    membership: c.FLAG_MEMBERSHIP,
    privateLobbies: c.FLAG_PRIVATE_LOBBIES,
    tournaments: c.FLAG_TOURNAMENTS,
    practiceArena: c.FLAG_PRACTICE_ARENA,
    responsibleLimits: c.FLAG_RESPONSIBLE_LIMITS,
    battleRoyale: c.FLAG_BATTLE_ROYALE,
    partialCashout: c.FLAG_PARTIAL_CASHOUT,
  };
}

/** Flags that are safe to expose to the client (UI "coming soon" labels etc). */
export function publicFlags(
  f: Flags,
): Pick<Flags, 'tier5' | 'tier100' | 'practiceArena' | 'battleRoyale'> {
  return {
    tier5: f.tier5,
    tier100: f.tier100,
    practiceArena: f.practiceArena,
    battleRoyale: f.battleRoyale,
  };
}
