/**
 * Gameplay constants. Shared by server simulation and client prediction so
 * both run identical physics. Distances are in world pixels.
 */

export const PROTOCOL_VERSION = 2;

// ---- Time: fixed timestep, physics never sees wall-clock dt ----
export const TICK_HZ = 20;
export const TICK_MS = 1000 / TICK_HZ; // 50
export const ticksFromSeconds = (s: number): number => Math.round(s * TICK_HZ);

// ---- Movement ----
/** Distance the head travels per tick at normal speed (220 px/s). */
export const SPEED_PER_TICK = 11;
export const BOOST_MULTIPLIER = 2;
/** Maximum heading change per tick, radians (~229 deg/s). */
export const MAX_TURN_PER_TICK = 0.2;
/** Spacing between body points. */
export const SEGMENT_SPACING = 8;

// ---- Length / mass ----
/** Mass is an integer; length in segments derives from it. */
export const START_MASS = 60;
export const MASS_PER_SEGMENT = 5;
export const MIN_SEGMENTS = 8;
/** Boost burns this much mass every BOOST_BURN_INTERVAL ticks. Never value. */
export const BOOST_BURN_MASS = 2;
export const BOOST_BURN_INTERVAL = 2;
/** Cannot boost at or below this mass. */
export const MIN_BOOST_MASS = 80;
/** Size cap from carried value: maxMass = BASE + cents * PER_CENT. */
export const MASS_CAP_BASE = 400;
export const MASS_CAP_PER_CENT = 4;

export function segmentCountForMass(mass: number): number {
  return Math.max(MIN_SEGMENTS, Math.floor(mass / MASS_PER_SEGMENT));
}

export function bodyRadiusForMass(mass: number): number {
  return 10 + Math.sqrt(mass) * 0.35;
}

export function maxMassForValue(valueCents: bigint): number {
  // Value only bounds physical size; this conversion never feeds a balance.
  return MASS_CAP_BASE + Number(valueCents) * MASS_CAP_PER_CENT;
}

// ---- Food ----
export const PELLET_MASS_MIN = 1;
export const PELLET_MASS_MAX = 3;
/** Target pellets per million square pixels of arena area. */
export const PELLET_DENSITY_PER_MPX = 90;
export const PELLET_REFILL_PER_TICK = 40;
export const PICKUP_RADIUS_BONUS = 14;

// ---- Gold ----
export const ORB_LIFETIME_TICKS = ticksFromSeconds(5 * 60);
/** Spill uses at most one orb per this many cents. */
export const ORB_MIN_CENTS = 2n;
export const MAX_ORBS_PER_DEATH = 60;

// ---- Wall ----
export const WALL_BASE_RADIUS = 1400;
export const WALL_RADIUS_PER_SQRT_PLAYER = 450;
export const WALL_MIN_RADIUS = 1400;
export const WALL_MAX_RADIUS = 12000;
export const WALL_CONTRACT_TICKS = ticksFromSeconds(4);
export const WALL_GROW_TICKS = ticksFromSeconds(2);

// ---- Spawn ----
/**
 * Spawn shield (owner decision, 28 Nov 2026, reversing the parity removal): a new snake is
 * intangible and wall-immune for 1.5 s, or until it boosts. Instant deaths drove new players away.
 */
export const SPAWN_PROTECTION_TICKS = ticksFromSeconds(1.5);
export const SPAWN_CANDIDATES_MIN = 25;
export const SPAWN_CANDIDATES_MAX = 30;
export const SPAWN_WALL_MARGIN_FRACTION = 0.15;
export const SPAWN_MIN_CLEARANCE = 250;
export const SPAWN_LOOKAHEAD_TICKS_MIN = ticksFromSeconds(1.5);
export const SPAWN_LOOKAHEAD_TICKS_MAX = ticksFromSeconds(2);
export const SPAWN_BODY_ANGLE_MIN = (30 * Math.PI) / 180;
/** A spawn point may not be within this distance of the player's own last death. */
export const SPAWN_LAST_DEATH_EXCLUSION = 300;

// ---- Sessions ----
export const DISCONNECT_GRACE_TICKS = ticksFromSeconds(30);

// ---- Networking ----
/** Radius around the player's head within which entities are sent. */
export const INTEREST_RADIUS = 1200;
/** Pellets are static, so they are resent only every N ticks (orbs and snakes every tick). */
export const PELLET_SNAPSHOT_EVERY = 6;
/** Gold orbs never move either; resent on the same cadence. */
export const ORB_SNAPSHOT_EVERY = 3;
/** Remote snakes are rendered this far behind the newest snapshot. */
export const INTERP_DELAY_MS = 100;
/** Server keeps at most this many queued inputs per player; extras are dropped. */
export const MAX_INPUT_QUEUE = 8;
/** Minimap data is delayed by this many ticks, so it never shows live positions. */
export const MINIMAP_DELAY_TICKS = ticksFromSeconds(2.5);

// ---- Play value (phases 1-3 only; replaced by real stakes in phase 5) ----
export const PLAY_VALUE_CENTS = 100n;
