/**
 * Money primitives. THE ONLY PLACE MONEY IS DIVIDED OR ROUNDED.
 *
 * Rules (see DECISIONS.md, "Rounding"):
 *  - Integers only. USD is integer cents (bigint). SOL is integer lamports (bigint).
 *  - Every division is floor division. Fees are floored, so rounding favours
 *    the player. Amounts the house pays out are floored, so the house never
 *    pays a fraction it does not hold. Sub-minimum remainders go to the house.
 *  - No float ever touches a balance.
 */

declare const usdBrand: unique symbol;
declare const lamportsBrand: unique symbol;
export type UsdCents = bigint & { readonly [usdBrand]: true };
export type Lamports = bigint & { readonly [lamportsBrand]: true };

export const cents = (v: bigint): UsdCents => v as UsdCents;
export const lamports = (v: bigint): Lamports => v as Lamports;

export const ZERO_CENTS = cents(0n);
export const LAMPORTS_PER_SOL = lamports(1_000_000_000n);

/** floor(a * num / den) for non-negative operands. The single rounding primitive. */
export function mulDivFloor(a: bigint, num: bigint, den: bigint): bigint {
  if (a < 0n || num < 0n || den <= 0n) {
    throw new RangeError('mulDivFloor expects a >= 0, num >= 0, den > 0');
  }
  return (a * num) / den;
}

/** floor(amount * bps / 10000). */
export function bpsOf(amount: UsdCents, bps: bigint): UsdCents {
  return cents(mulDivFloor(amount, bps, 10000n));
}

/**
 * Split a total into n integer parts that sum exactly to the total.
 * The first (total % n) parts receive one extra unit.
 */
export function splitExact(total: UsdCents, n: bigint): UsdCents[] {
  if (n <= 0n) throw new RangeError('splitExact: n must be positive');
  if (total < 0n) throw new RangeError('splitExact: total must be non-negative');
  const base = total / n;
  const rem = total % n;
  const out: UsdCents[] = [];
  for (let i = 0n; i < n; i++) out.push(cents(base + (i < rem ? 1n : 0n)));
  return out;
}

export function sumCents(values: readonly UsdCents[]): UsdCents {
  let s = 0n;
  for (const v of values) s += v;
  return cents(s);
}

// ------------------------------------------------------------ SOL <-> USD
/**
 * Prices are integer micro-USD per 1 SOL (1 USD = 1_000_000 micro-USD).
 * cents = lamports * microUsdPerSol / (1e9 lamports/SOL * 1e4 micro/cent)
 */
export type MicroUsdPerSol = bigint & { readonly __microUsdPerSol: true };
export const microUsdPerSol = (v: bigint): MicroUsdPerSol => v as MicroUsdPerSol;
const LAMPORT_MICRO_TO_CENTS = 10_000_000_000_000n; // 1e9 * 1e4

/** Value of a lamport amount in cents, floored (house never credits a fraction it does not hold). */
export function lamportsToCentsFloor(amount: Lamports, price: MicroUsdPerSol): UsdCents {
  if (price <= 0n) throw new RangeError('price must be positive');
  return cents(mulDivFloor(amount, price, LAMPORT_MICRO_TO_CENTS));
}

/** Lamports purchasable with a cent amount, floored (house never pays a fraction it does not hold). */
export function centsToLamportsFloor(amount: UsdCents, price: MicroUsdPerSol): Lamports {
  if (price <= 0n) throw new RangeError('price must be positive');
  return lamports(mulDivFloor(amount, LAMPORT_MICRO_TO_CENTS, price));
}

/** "1.234567890 SOL" style. Display only. */
export function formatSol(v: Lamports): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / LAMPORTS_PER_SOL;
  const frac = (a % LAMPORTS_PER_SOL).toString().padStart(9, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toString()}${frac ? `.${frac}` : ''} SOL`;
}

/** "$1,234.56" style. Display only. */
export function formatUsd(v: UsdCents): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const dollars = (a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const c = (a % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}$${dollars}.${c}`;
}

/**
 * SOL for people: at most `decimals` places, rounded down (display only), "<0.0001 SOL" for
 * dust, "0 SOL" for nothing. formatSol keeps every lamport for receipts and logs.
 */
export function formatSolShort(v: Lamports, decimals = 4): string {
  const places = Math.max(1, Math.min(9, Math.trunc(decimals) || 1));
  const neg = v < 0n;
  const a = neg ? -v : v;
  if (a === 0n) return '0 SOL';
  const unit = LAMPORTS_PER_SOL / 10n ** BigInt(places);
  const shown = (a / unit) * unit;
  if (shown === 0n) return `${neg ? '-' : ''}<0.${'0'.repeat(places - 1)}1 SOL`;
  return formatSol(lamports(neg ? -shown : shown));
}
