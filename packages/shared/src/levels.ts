/**
 * XP and levels. Earned only in paid games (practice and guests earn none).
 * Levels are cosmetic standing: they never change gameplay or payouts.
 *
 * XP per game: 10 for playing, 20 per kill, 1 per 10 s alive, 25 for a
 * completed cashout; capped per game so farming one long life is limited.
 * Level L starts at 100 * L * (L - 1) / 2 XP (Lv.1 at 0, Lv.2 at 100, Lv.3 at 300...).
 */
export const XP_PER_GAME = 10;
export const XP_PER_KILL = 20;
export const XP_PER_10S_ALIVE = 1;
export const XP_PER_CASHOUT = 25;
export const XP_CAP_PER_GAME = 500;

export interface LifeSummary {
  kills: number;
  secondsAlive: number;
  cashedOut: boolean;
}

export function xpForLife(l: LifeSummary): number {
  const raw =
    XP_PER_GAME +
    XP_PER_KILL * Math.max(0, l.kills) +
    XP_PER_10S_ALIVE * Math.floor(Math.max(0, l.secondsAlive) / 10) +
    (l.cashedOut ? XP_PER_CASHOUT : 0);
  return Math.min(XP_CAP_PER_GAME, raw);
}

/** Total XP at which `level` begins. */
export function xpForLevel(level: number): number {
  return (100 * level * (level - 1)) / 2;
}

export function levelOf(xp: number): { level: number; into: number; span: number } {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level++;
  const start = xpForLevel(level);
  return { level, into: xp - start, span: xpForLevel(level + 1) - start };
}
