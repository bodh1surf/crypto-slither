/**
 * Wire protocol. Hot-path messages (input, snapshot) are binary; rare control
 * messages are JSON text frames. The client only ever sends intent:
 * seq, angle, boost. It never sends a position or a value.
 */
import { PROTOCOL_VERSION } from './constants.js';

export const BIN = {
  input: 1,
  snapshot: 2,
} as const;

// ---------------------------------------------------------------- Input (C2S)

export interface InputMsg {
  seq: number;
  angle: number;
  boost: boolean;
}

export const INPUT_BYTES = 10;

export function encodeInput(m: InputMsg): ArrayBuffer {
  const buf = new ArrayBuffer(INPUT_BYTES);
  const dv = new DataView(buf);
  dv.setUint8(0, BIN.input);
  dv.setUint32(1, m.seq >>> 0, true);
  dv.setFloat32(5, m.angle, true);
  dv.setUint8(9, m.boost ? 1 : 0);
  return buf;
}

/** Returns null for anything malformed. The server treats null as a violation. */
export function decodeInput(bytes: Uint8Array): InputMsg | null {
  if (bytes.byteLength !== INPUT_BYTES) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint8(0) !== BIN.input) return null;
  const angle = dv.getFloat32(5, true);
  const flags = dv.getUint8(9);
  if (!Number.isFinite(angle) || Math.abs(angle) > 64 || flags > 1) return null;
  return { seq: dv.getUint32(1, true), angle, boost: flags === 1 };
}

// ------------------------------------------------------------- Snapshot (S2C)

export const SNAKE_FLAG = {
  protected: 1,
  boosting: 2,
  cashingOut: 4,
  disconnected: 8,
} as const;

export interface SnakeView {
  id: number;
  flags: number;
  mass: number;
  angle: number;
  valueCents: bigint;
  /** Flat x,y pairs, head first. */
  points: ArrayLike<number>;
}

export interface PelletView {
  x: number;
  y: number;
  mass: number;
}

export interface OrbView {
  id: number;
  x: number;
  y: number;
  valueCents: bigint;
}

export interface Snapshot {
  tick: number;
  /** Last input seq the server applied for this client. */
  ackSeq: number;
  /** Own snake id, 0 if not alive. */
  selfId: number;
  wallRadius: number;
  /** Server tick duration in tenths of a ms (debug overlay). */
  tickCost: number;
  snakes: SnakeView[];
  /** null = unchanged since the previous snapshot that carried pellets. */
  pellets: PelletView[] | null;
  orbs: OrbView[];
}

const PELLETS_UNCHANGED = 0xffff;

const U32_MAX = 0xffffffffn;

function centsToU32(v: bigint): number {
  if (v < 0n || v > U32_MAX) throw new RangeError('value out of u32 range for wire');
  return Number(v);
}

export function encodeSnapshot(s: Snapshot): ArrayBuffer {
  let size = 1 + 4 + 4 + 2 + 4 + 2 + 2 + 2 + 2;
  for (const sn of s.snakes) size += 2 + 1 + 4 + 4 + 4 + 2 + sn.points.length * 4;
  size += (s.pellets?.length ?? 0) * 9 + s.orbs.length * 16;
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  let o = 0;
  dv.setUint8(o, BIN.snapshot);
  o += 1;
  dv.setUint32(o, s.tick >>> 0, true);
  o += 4;
  dv.setUint32(o, s.ackSeq >>> 0, true);
  o += 4;
  dv.setUint16(o, s.selfId, true);
  o += 2;
  dv.setFloat32(o, s.wallRadius, true);
  o += 4;
  dv.setUint16(o, Math.min(0xffff, Math.max(0, Math.round(s.tickCost))), true);
  o += 2;
  dv.setUint16(o, s.snakes.length, true);
  o += 2;
  if (s.pellets && s.pellets.length >= PELLETS_UNCHANGED) throw new RangeError('too many pellets');
  dv.setUint16(o, s.pellets ? s.pellets.length : PELLETS_UNCHANGED, true);
  o += 2;
  dv.setUint16(o, s.orbs.length, true);
  o += 2;
  for (const sn of s.snakes) {
    dv.setUint16(o, sn.id, true);
    o += 2;
    dv.setUint8(o, sn.flags);
    o += 1;
    dv.setUint32(o, sn.mass >>> 0, true);
    o += 4;
    dv.setFloat32(o, sn.angle, true);
    o += 4;
    dv.setUint32(o, centsToU32(sn.valueCents), true);
    o += 4;
    const n = sn.points.length >> 1;
    dv.setUint16(o, n, true);
    o += 2;
    for (let i = 0; i < n * 2; i++) {
      dv.setFloat32(o, sn.points[i] as number, true);
      o += 4;
    }
  }
  for (const p of s.pellets ?? []) {
    dv.setFloat32(o, p.x, true);
    dv.setFloat32(o + 4, p.y, true);
    dv.setUint8(o + 8, p.mass);
    o += 9;
  }
  for (const g of s.orbs) {
    dv.setUint32(o, g.id >>> 0, true);
    dv.setFloat32(o + 4, g.x, true);
    dv.setFloat32(o + 8, g.y, true);
    dv.setUint32(o + 12, centsToU32(g.valueCents), true);
    o += 16;
  }
  return buf;
}

export function decodeSnapshot(bytes: Uint8Array): Snapshot | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 23 || dv.getUint8(0) !== BIN.snapshot) return null;
  let o = 1;
  const tick = dv.getUint32(o, true);
  o += 4;
  const ackSeq = dv.getUint32(o, true);
  o += 4;
  const selfId = dv.getUint16(o, true);
  o += 2;
  const wallRadius = dv.getFloat32(o, true);
  o += 4;
  const tickCost = dv.getUint16(o, true);
  o += 2;
  const ns = dv.getUint16(o, true);
  o += 2;
  const np = dv.getUint16(o, true);
  o += 2;
  const no = dv.getUint16(o, true);
  o += 2;
  const snakes: SnakeView[] = [];
  for (let k = 0; k < ns; k++) {
    const id = dv.getUint16(o, true);
    const flags = dv.getUint8(o + 2);
    const mass = dv.getUint32(o + 3, true);
    const angle = dv.getFloat32(o + 7, true);
    const valueCents = BigInt(dv.getUint32(o + 11, true));
    const n = dv.getUint16(o + 15, true);
    o += 17;
    const points = new Float32Array(n * 2);
    for (let i = 0; i < n * 2; i++) {
      points[i] = dv.getFloat32(o, true);
      o += 4;
    }
    snakes.push({ id, flags, mass, angle, valueCents, points });
  }
  const pellets: PelletView[] | null = np === PELLETS_UNCHANGED ? null : [];
  for (let k = 0; pellets && k < np; k++) {
    pellets.push({
      x: dv.getFloat32(o, true),
      y: dv.getFloat32(o + 4, true),
      mass: dv.getUint8(o + 8),
    });
    o += 9;
  }
  const orbs: OrbView[] = [];
  for (let k = 0; k < no; k++) {
    orbs.push({
      id: dv.getUint32(o, true),
      x: dv.getFloat32(o + 4, true),
      y: dv.getFloat32(o + 8, true),
      valueCents: BigInt(dv.getUint32(o + 12, true)),
    });
    o += 16;
  }
  return { tick, ackSeq, selfId, wallRadius, tickCost, snakes, pellets, orbs };
}

// ----------------------------------------------------------- Control (JSON)

export type ClientControl =
  | { t: 'hello'; v: number; name: string; token?: string }
  | { t: 'ping'; c: number }
  | { t: 'respawn' }
  | { t: 'telemetry'; divergencePx: number }
  /** Start a cashout. amountCents (decimal string) = partial cashout; omitted = everything. */
  | { t: 'cashout'; amountCents?: string }
  | { t: 'cashoutCancel' };

export type CashoutRejectReason =
  | 'not_alive'
  | 'already'
  | 'cooldown'
  | 'below_minimum'
  | 'invalid_amount'
  | 'partial_disabled'
  | 'unpaid_arena';

export type EntryRejectReason =
  | 'sign_in_required'
  | 'insufficient_balance'
  | 'terms_required'
  | 'account_unavailable'
  | 'unavailable';

export interface RosterEntry {
  id: number;
  name: string;
}

export type DeathReason = 'body' | 'wall' | 'headOn' | 'disconnect';

export type ServerControl =
  | {
      t: 'welcome';
      v: number;
      token: string | null;
      signedIn: boolean;
      tick: number;
      tickHz: number;
      resumed: boolean;
    }
  | { t: 'spawned'; snakeId: number }
  | { t: 'died'; reason: DeathReason; killer: string | null; valueCents: string }
  | { t: 'roster'; add: RosterEntry[]; remove: number[] }
  | { t: 'kicked'; reason: 'new_session' | 'protocol' | 'shutdown' | 'rate_limited' }
  | { t: 'pong'; c: number; s: number }
  | { t: 'error'; code: string; message: string }
  | { t: 'cashoutStarted'; endsAtTick: number; amountCents: string | null }
  | { t: 'cashoutCancelled'; cooldownUntilTick: number }
  | { t: 'cashoutRejected'; reason: CashoutRejectReason }
  | {
      t: 'cashedOut';
      grossCents: string;
      rakeCents: string;
      netCents: string;
      remainingCents: string;
    }
  | { t: 'entryRejected'; reason: EntryRejectReason }
  | { t: 'refunded'; cents: string; reason: 'server_fault' }
  | { t: 'arena'; tier: string; paid: boolean; stakeCents: string; partialCashout: boolean };

export const NAME_MAX = 16;

/** Validate untrusted control JSON. Returns null when malformed. */
export function parseClientControl(text: string): ClientControl | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const m = raw as Record<string, unknown>;
  switch (m['t']) {
    case 'hello': {
      if (m['v'] !== PROTOCOL_VERSION || typeof m['name'] !== 'string') return null;
      const name = sanitizeName(m['name']);
      const token = m['token'];
      if (
        token !== undefined &&
        (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(token))
      ) {
        return null;
      }
      return token === undefined
        ? { t: 'hello', v: PROTOCOL_VERSION, name }
        : { t: 'hello', v: PROTOCOL_VERSION, name, token };
    }
    case 'ping':
      return typeof m['c'] === 'number' && Number.isFinite(m['c'])
        ? { t: 'ping', c: m['c'] }
        : null;
    case 'respawn':
      return { t: 'respawn' };
    case 'telemetry':
      return typeof m['divergencePx'] === 'number' && Number.isFinite(m['divergencePx'])
        ? { t: 'telemetry', divergencePx: m['divergencePx'] }
        : null;
    case 'cashout': {
      const a = m['amountCents'];
      if (a === undefined) return { t: 'cashout' };
      return typeof a === 'string' && /^[1-9][0-9]{0,12}$/.test(a)
        ? { t: 'cashout', amountCents: a }
        : null;
    }
    case 'cashoutCancel':
      return { t: 'cashoutCancel' };
    default:
      return null;
  }
}

export function sanitizeName(n: string): string {
  // Printable characters only, trimmed, length-capped.
  const cleaned = Array.from(n.replace(/[\p{C}<>]/gu, '').trim())
    .slice(0, NAME_MAX)
    .join('');
  return cleaned.length > 0 ? cleaned : 'Anonymous';
}
