/**
 * Wire protocol. Hot-path messages (input, snapshot) are binary; rare control
 * messages are JSON text frames. The client only ever sends intent:
 * seq, angle, boost. It never sends a position or a value.
 */
import { PROTOCOL_VERSION } from './constants.js';

export const BIN = {
  input: 1,
  snapshot: 2,
  minimap: 3,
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
//
// Protocol v2: delta bodies. A snake record always carries the head position
// (float32). Its full body (int16-quantised points) is sent only as a
// KEYFRAME: on first sight, after re-entering view, and every
// KEYFRAME_EVERY_TICKS. Between keyframes the client rebuilds the body by
// running the shared followChain() from the head, exactly as the server does.
// WebSocket runs over TCP, so records arrive complete and in order.

export const SNAKE_FLAG = {
  protected: 1,
  boosting: 2,
  cashingOut: 4,
  disconnected: 8,
  /** Wire only: this record carries the full body. */
  keyframe: 0x80,
} as const;

/** Full body is resent at least this often (1 s) to correct any drift. */
export const KEYFRAME_EVERY_TICKS = 20;

/** A reconstructed snake with its full body (what the renderer draws). */
export interface SnakeView {
  id: number;
  flags: number;
  mass: number;
  angle: number;
  valueCents: bigint;
  /** Flat x,y pairs, head first. */
  points: ArrayLike<number>;
  /** Display name (sent with keyframes, so only for snakes in view). */
  name?: string;
  /** Cosmetic skin wire id (keyframes only). */
  skin?: number;
}

/** A snake as it arrives on the wire. */
export interface SnakeWire {
  id: number;
  flags: number;
  mass: number;
  angle: number;
  valueCents: bigint;
  headX: number;
  headY: number;
  /** Number of body points the server has this tick. */
  segments: number;
  /** Full body (head first) on keyframes; null on head-only updates. */
  points: Float32Array | null;
  /** Display name on keyframes; null on head-only updates. */
  name: string | null;
  /** Skin wire id on keyframes; null on head-only updates. */
  skin: number | null;
}

const utf8 = new TextEncoder();
const utf8d = new TextDecoder();
/** Names are at most NAME_MAX characters; their UTF-8 form fits a u8 length. */
function nameBytes(name: string | undefined): Uint8Array {
  const b = utf8.encode(name ?? '');
  return b.byteLength > 255 ? b.subarray(0, 255) : b;
}

export interface PelletView {
  x: number;
  y: number;
  mass: number;
}

export interface OrbView {
  x: number;
  y: number;
  valueCents: bigint;
}

export interface SnapshotHeader {
  tick: number;
  /** Last input seq the server applied for this client. */
  ackSeq: number;
  /** Own snake id, 0 if not alive. */
  selfId: number;
  wallRadius: number;
  /** Server tick duration in tenths of a ms (debug overlay). */
  tickCost: number;
}

export interface Snapshot extends SnapshotHeader {
  snakes: SnakeWire[];
  /** null = unchanged since the previous snapshot that carried pellets. */
  pellets: PelletView[] | null;
  /** null = unchanged since the previous snapshot that carried orbs. */
  orbs: OrbView[] | null;
}

const UNCHANGED = 0xffff;
const U32_MAX = 0xffffffffn;
const HEADER_BYTES = 1 + 4 + 4 + 2 + 4 + 2 + 2 + 2 + 2;
const SNAKE_FIXED = 2 + 1 + 4 + 4 + 4 + 4 + 4 + 2; // ... headX, headY, segment count

function centsToU32(v: bigint): number {
  if (v < 0n || v > U32_MAX) throw new RangeError('value out of u32 range for wire');
  return Number(v);
}

const q16 = (v: number): number => Math.max(-32768, Math.min(32767, Math.round(v)));

/** Encode one snake record. The server caches both variants once per tick. */
export function encodeSnakeRecord(sn: SnakeView, keyframe: boolean): Uint8Array {
  const n = sn.points.length >> 1;
  if (n > 0xffff) throw new RangeError('body too long for wire');
  const nb = keyframe ? nameBytes(sn.name) : null;
  const size =
    SNAKE_FIXED + (keyframe ? Math.max(0, n - 1) * 4 + 1 + (nb?.byteLength ?? 0) + 1 : 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, sn.id, true);
  dv.setUint8(2, (sn.flags & 0x7f) | (keyframe ? SNAKE_FLAG.keyframe : 0));
  dv.setUint32(3, sn.mass >>> 0, true);
  dv.setFloat32(7, sn.angle, true);
  dv.setUint32(11, centsToU32(sn.valueCents), true);
  dv.setFloat32(15, (sn.points[0] as number | undefined) ?? 0, true);
  dv.setFloat32(19, (sn.points[1] as number | undefined) ?? 0, true);
  dv.setUint16(23, n, true);
  if (keyframe) {
    let o = 25;
    for (let i = 1; i < n; i++) {
      dv.setInt16(o, q16(sn.points[i * 2] as number), true);
      dv.setInt16(o + 2, q16(sn.points[i * 2 + 1] as number), true);
      o += 4;
    }
    dv.setUint8(o, nb?.byteLength ?? 0);
    if (nb) out.set(nb, o + 1);
    dv.setUint8(o + 1 + (nb?.byteLength ?? 0), (sn.skin ?? 0) & 0xff);
  }
  return out;
}

/** Pellets and orbs never move, so whole-pixel positions (int16) are exact enough. */
export const PELLET_WIRE_BYTES = 5;
export const ORB_WIRE_BYTES = 8;

export function writePellet(dv: DataView, o: number, p: PelletView): void {
  dv.setInt16(o, q16(p.x), true);
  dv.setInt16(o + 2, q16(p.y), true);
  dv.setUint8(o + 4, p.mass);
}

export function writeOrb(dv: DataView, o: number, g: OrbView): void {
  dv.setInt16(o, q16(g.x), true);
  dv.setInt16(o + 2, q16(g.y), true);
  dv.setUint32(o + 4, centsToU32(g.valueCents), true);
}

/** Pre-encoded item bytes (e.g. per-cell chunks) and how many items they hold. */
export interface WireChunks {
  chunks: readonly Uint8Array[];
  count: number;
}

/** Assemble from cached snake records and pre-encoded pellet/orb chunks (null = unchanged). */
export function assembleSnapshotChunks(
  h: SnapshotHeader,
  records: readonly Uint8Array[],
  pellets: WireChunks | null,
  orbs: WireChunks | null,
  alloc: (size: number) => Uint8Array = (n) => new Uint8Array(n),
): Uint8Array {
  if (records.length >= UNCHANGED) throw new RangeError('too many snakes');
  if (pellets && pellets.count >= UNCHANGED) throw new RangeError('too many pellets');
  if (orbs && orbs.count >= UNCHANGED) throw new RangeError('too many orbs');
  let size = HEADER_BYTES;
  for (const r of records) size += r.byteLength;
  for (const c of pellets?.chunks ?? []) size += c.byteLength;
  for (const c of orbs?.chunks ?? []) size += c.byteLength;
  const bytes = alloc(size);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, size);
  dv.setUint8(0, BIN.snapshot);
  dv.setUint32(1, h.tick >>> 0, true);
  dv.setUint32(5, h.ackSeq >>> 0, true);
  dv.setUint16(9, h.selfId, true);
  dv.setFloat32(11, h.wallRadius, true);
  dv.setUint16(15, Math.min(0xffff, Math.max(0, Math.round(h.tickCost))), true);
  dv.setUint16(17, records.length, true);
  dv.setUint16(19, pellets ? pellets.count : UNCHANGED, true);
  dv.setUint16(21, orbs ? orbs.count : UNCHANGED, true);
  let o = HEADER_BYTES;
  for (const part of [records, pellets?.chunks ?? [], orbs?.chunks ?? []]) {
    for (const r of part) {
      bytes.set(r, o);
      o += r.byteLength;
    }
  }
  return bytes;
}

/** Assemble a snapshot from cached snake records plus pellets and orbs. */
export function assembleSnapshot(
  h: SnapshotHeader,
  records: readonly Uint8Array[],
  pellets: readonly PelletView[] | null,
  orbs: readonly OrbView[] | null,
): ArrayBuffer {
  if (records.length >= UNCHANGED) throw new RangeError('too many snakes');
  if (pellets && pellets.length >= UNCHANGED) throw new RangeError('too many pellets');
  if (orbs && orbs.length >= UNCHANGED) throw new RangeError('too many orbs');
  let size = HEADER_BYTES;
  for (const r of records) size += r.byteLength;
  size += (pellets?.length ?? 0) * PELLET_WIRE_BYTES + (orbs?.length ?? 0) * ORB_WIRE_BYTES;
  const buf = new ArrayBuffer(size);
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  dv.setUint8(0, BIN.snapshot);
  dv.setUint32(1, h.tick >>> 0, true);
  dv.setUint32(5, h.ackSeq >>> 0, true);
  dv.setUint16(9, h.selfId, true);
  dv.setFloat32(11, h.wallRadius, true);
  dv.setUint16(15, Math.min(0xffff, Math.max(0, Math.round(h.tickCost))), true);
  dv.setUint16(17, records.length, true);
  dv.setUint16(19, pellets ? pellets.length : UNCHANGED, true);
  dv.setUint16(21, orbs ? orbs.length : UNCHANGED, true);
  let o = HEADER_BYTES;
  for (const r of records) {
    bytes.set(r, o);
    o += r.byteLength;
  }
  for (const p of pellets ?? []) {
    writePellet(dv, o, p);
    o += PELLET_WIRE_BYTES;
  }
  for (const g of orbs ?? []) {
    writeOrb(dv, o, g);
    o += ORB_WIRE_BYTES;
  }
  return buf;
}

/** Convenience for tests and tools: every snake as a keyframe. */
export function encodeSnapshot(
  s: SnapshotHeader & { snakes: SnakeView[]; pellets: PelletView[] | null; orbs: OrbView[] | null },
): ArrayBuffer {
  return assembleSnapshot(
    s,
    s.snakes.map((sn) => encodeSnakeRecord(sn, true)),
    s.pellets,
    s.orbs,
  );
}

export function decodeSnapshot(bytes: Uint8Array): Snapshot | null {
  if (bytes.byteLength < HEADER_BYTES) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint8(0) !== BIN.snapshot) return null;
  const tick = dv.getUint32(1, true);
  const ackSeq = dv.getUint32(5, true);
  const selfId = dv.getUint16(9, true);
  const wallRadius = dv.getFloat32(11, true);
  const tickCost = dv.getUint16(15, true);
  const ns = dv.getUint16(17, true);
  const np = dv.getUint16(19, true);
  const no = dv.getUint16(21, true);
  let o = HEADER_BYTES;
  const snakes: SnakeWire[] = [];
  for (let k = 0; k < ns; k++) {
    const id = dv.getUint16(o, true);
    const rawFlags = dv.getUint8(o + 2);
    const mass = dv.getUint32(o + 3, true);
    const angle = dv.getFloat32(o + 7, true);
    const valueCents = BigInt(dv.getUint32(o + 11, true));
    const headX = dv.getFloat32(o + 15, true);
    const headY = dv.getFloat32(o + 19, true);
    const n = dv.getUint16(o + 23, true);
    o += SNAKE_FIXED;
    let points: Float32Array | null = null;
    let name: string | null = null;
    let skin: number | null = null;
    if ((rawFlags & SNAKE_FLAG.keyframe) !== 0) {
      points = new Float32Array(n * 2);
      points[0] = headX;
      points[1] = headY;
      for (let i = 1; i < n; i++) {
        points[i * 2] = dv.getInt16(o, true);
        points[i * 2 + 1] = dv.getInt16(o + 2, true);
        o += 4;
      }
      const nl = dv.getUint8(o);
      name = utf8d.decode(bytes.subarray(o + 1, o + 1 + nl));
      skin = dv.getUint8(o + 1 + nl);
      o += 1 + nl + 1;
    }
    snakes.push({
      id,
      flags: rawFlags & 0x7f,
      mass,
      angle,
      valueCents,
      headX,
      headY,
      segments: n,
      points,
      name,
      skin,
    });
  }
  const pellets: PelletView[] | null = np === UNCHANGED ? null : [];
  for (let k = 0; pellets && k < np; k++) {
    pellets.push({
      x: dv.getInt16(o, true),
      y: dv.getInt16(o + 2, true),
      mass: dv.getUint8(o + 4),
    });
    o += PELLET_WIRE_BYTES;
  }
  const orbs: OrbView[] | null = no === UNCHANGED ? null : [];
  for (let k = 0; orbs && k < no; k++) {
    orbs.push({
      x: dv.getInt16(o, true),
      y: dv.getInt16(o + 2, true),
      valueCents: BigInt(dv.getUint32(o + 4, true)),
    });
    o += ORB_WIRE_BYTES;
  }
  return { tick, ackSeq, selfId, wallRadius, tickCost, snakes, pellets, orbs };
}

/**
 * Lightweight decode for load-test bots: header plus one snake's record,
 * skipping everything else without allocating.
 */
export function decodeHeaderAndSnake(
  bytes: Uint8Array,
  id: number,
): { header: SnapshotHeader; snake: SnakeWire | null } | null {
  if (bytes.byteLength < HEADER_BYTES) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint8(0) !== BIN.snapshot) return null;
  const header: SnapshotHeader = {
    tick: dv.getUint32(1, true),
    ackSeq: dv.getUint32(5, true),
    selfId: dv.getUint16(9, true),
    wallRadius: dv.getFloat32(11, true),
    tickCost: dv.getUint16(15, true),
  };
  const ns = dv.getUint16(17, true);
  let o = HEADER_BYTES;
  for (let k = 0; k < ns; k++) {
    const sid = dv.getUint16(o, true);
    const rawFlags = dv.getUint8(o + 2);
    const n = dv.getUint16(o + 23, true);
    const key = (rawFlags & SNAKE_FLAG.keyframe) !== 0;
    const bodyLen = SNAKE_FIXED + (key ? Math.max(0, n - 1) * 4 : 0);
    const len = key ? bodyLen + 1 + dv.getUint8(o + bodyLen) + 1 : bodyLen;
    if (sid === id) {
      const one = decodeSnapshot(
        new Uint8Array(
          // Re-wrap as a one-snake snapshot and reuse the full decoder.
          (() => {
            const b = new Uint8Array(HEADER_BYTES + len);
            b.set(bytes.subarray(0, HEADER_BYTES), 0);
            new DataView(b.buffer).setUint16(17, 1, true);
            new DataView(b.buffer).setUint16(19, UNCHANGED, true);
            new DataView(b.buffer).setUint16(21, UNCHANGED, true);
            b.set(bytes.subarray(o, o + len), HEADER_BYTES);
            return b;
          })(),
        ),
      );
      return { header, snake: one?.snakes[0] ?? null };
    }
    o += len;
  }
  return { header, snake: null };
}

// -------------------------------------------------------------- Minimap (S2C)
// Delayed overview: wall radius and every head, quantised to int8 relative to
// the radius. The crown marks the highest carried value; no values are sent.

export interface MinimapFrame {
  wallRadius: number;
  /** Flat x,y pairs in [-1, 1] of the wall radius. */
  dots: Float32Array;
  /** Index into dots (pair index) of the crowned snake, or -1. */
  crown: number;
}

export function encodeMinimap(
  wallRadius: number,
  heads: ArrayLike<number>,
  crown: number,
): Uint8Array {
  const n = Math.min(0xfffe, heads.length >> 1);
  const out = new Uint8Array(1 + 4 + 2 + 2 + n * 2);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, BIN.minimap);
  dv.setFloat32(1, wallRadius, true);
  dv.setUint16(5, n, true);
  dv.setUint16(7, crown >= 0 && crown < n ? crown : 0xffff, true);
  const q = (v: number): number =>
    Math.max(-127, Math.min(127, Math.round((v / wallRadius) * 127)));
  for (let i = 0; i < n; i++) {
    dv.setInt8(9 + i * 2, q(heads[i * 2] as number));
    dv.setInt8(10 + i * 2, q(heads[i * 2 + 1] as number));
  }
  return out;
}

export function decodeMinimap(bytes: Uint8Array): MinimapFrame | null {
  if (bytes.byteLength < 9 || bytes[0] !== BIN.minimap) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint16(5, true);
  if (bytes.byteLength < 9 + n * 2) return null;
  const c = dv.getUint16(7, true);
  const dots = new Float32Array(n * 2);
  for (let i = 0; i < n * 2; i++) dots[i] = dv.getInt8(9 + i) / 127;
  return { wallRadius: dv.getFloat32(1, true), dots, crown: c === 0xffff ? -1 : c };
}

// ----------------------------------------------------------- Control (JSON)

/**
 * Practice difficulty. Training is clearly labelled as easier than real games; Real-speed
 * matches the full bot count and skill. Paid games never have bots.
 */
export type PracticeDifficulty = 'training' | 'normal' | 'real';

export type ClientControl =
  | { t: 'hello'; v: number; name: string; token?: string }
  | { t: 'ping'; c: number }
  | { t: 'respawn' }
  | { t: 'telemetry'; divergencePx: number }
  /** Start a cashout of everything carried (hold to cash out; release = cashoutCancel). */
  | { t: 'cashout' }
  | { t: 'cashoutCancel' }
  /** Enter / leave the bots-only practice arena, at a difficulty (default normal). */
  | { t: 'practice'; difficulty?: PracticeDifficulty }
  /** Choose the stake tier ($1 / $10 / $100) before playing. */
  | { t: 'selectTier'; tier: string }
  | { t: 'leavePractice' }
  /** While dead: watch the killer (or the richest snake) until the next respawn. */
  | { t: 'spectate' };

export type CashoutRejectReason =
  'not_alive' | 'already' | 'cooldown' | 'below_minimum' | 'invalid_amount' | 'unpaid_arena';

export type EntryRejectReason =
  | 'sign_in_required'
  | 'insufficient_balance'
  | 'terms_required'
  | 'account_unavailable'
  | 'practice_unavailable'
  | 'tier_unavailable'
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
  | {
      t: 'died';
      reason: DeathReason;
      killer: string | null;
      valueCents: string;
      /** Life summary for the death screen. */
      secondsAlive: number;
      kills: number;
      peakCents: string;
    }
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
  /**
   * Once a second: the arena's ten snakes carrying the most (values are public; they show
   * above every snake), plus this player's own rank (null while not alive) and the count.
   */
  | {
      t: 'top';
      rows: { name: string; valueCents: string }[];
      rank: number | null;
      of: number;
    }
  /** Kill feed: sent to everyone in the arena. valueCents = what the victim carried. */
  | { t: 'kill'; killer: string; victim: string; valueCents: string }
  /** A friend sent you a direct message (open the DMs panel to read it). */
  | { t: 'dm'; from: string }
  /** Who a dead player is now watching; snakeId 0 = nobody to watch. */
  | { t: 'spectating'; snakeId: number; name: string | null }
  | {
      t: 'arena';
      tier: string;
      paid: boolean;
      practice: boolean;
      stakeCents: string;
      /** Practice only: how hard the bots are. */
      difficulty?: PracticeDifficulty;
    };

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
      return m['amountCents'] === undefined ? { t: 'cashout' } : null;
    }
    case 'cashoutCancel':
      return { t: 'cashoutCancel' };
    case 'practice': {
      const d = m['difficulty'];
      return d === 'training' || d === 'normal' || d === 'real'
        ? { t: 'practice', difficulty: d }
        : { t: 'practice' };
    }
    case 'selectTier':
      return typeof m['tier'] === 'string' && /^usd(1|10|100)$/.test(m['tier'])
        ? { t: 'selectTier', tier: m['tier'] }
        : null;
    case 'leavePractice':
      return { t: 'leavePractice' };
    case 'spectate':
      return { t: 'spectate' };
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
