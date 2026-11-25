/**
 * Pre-encoded wire chunks for static items (pellets, orbs), one chunk per
 * coarse cell. A chunk is re-encoded only when its cell changed, so a
 * snapshot copies a handful of ready byte arrays instead of scanning and
 * encoding every item for every player.
 */
export const WIRE_CELL = 512;
const OFFSET = 32768;
const cellKey = (cx: number, cy: number): number => (cx + OFFSET) * 65536 + (cy + OFFSET);

export interface WireItem {
  id: number;
  x: number;
  y: number;
}

interface Cell<T> {
  items: Map<number, T>;
  bytes: Uint8Array | null;
}

export class WireLayer<T extends WireItem> {
  private readonly cells = new Map<number, Cell<T>>();
  private readonly where = new Map<number, number>();

  constructor(
    readonly bytesPer: number,
    private readonly encode: (dv: DataView, offset: number, item: T) => void,
  ) {}

  private keyOf(x: number, y: number): number {
    return cellKey(Math.floor(x / WIRE_CELL), Math.floor(y / WIRE_CELL));
  }

  add(item: T): void {
    const k = this.keyOf(item.x, item.y);
    let c = this.cells.get(k);
    if (!c) {
      c = { items: new Map(), bytes: null };
      this.cells.set(k, c);
    }
    c.items.set(item.id, item);
    c.bytes = null;
    this.where.set(item.id, k);
  }

  remove(item: T): void {
    const k = this.where.get(item.id);
    if (k === undefined) return;
    this.where.delete(item.id);
    const c = this.cells.get(k);
    if (!c) return;
    c.items.delete(item.id);
    c.bytes = null;
    if (c.items.size === 0) this.cells.delete(k);
  }

  /** Call after changing an item's position (or any encoded field). */
  update(item: T): void {
    this.remove(item);
    this.add(item);
  }

  private bytesOf(c: Cell<T>): Uint8Array {
    if (!c.bytes) {
      const out = new Uint8Array(c.items.size * this.bytesPer);
      const dv = new DataView(out.buffer);
      let o = 0;
      for (const it of c.items.values()) {
        this.encode(dv, o, it);
        o += this.bytesPer;
      }
      c.bytes = out;
    }
    return c.bytes;
  }

  /** Encoded chunks for every cell overlapping the box of half-size h around (x, y). */
  chunksInBox(
    x: number,
    y: number,
    h: number,
    maxItems: number,
  ): { chunks: Uint8Array[]; count: number } {
    const x0 = Math.floor((x - h) / WIRE_CELL);
    const x1 = Math.floor((x + h) / WIRE_CELL);
    const y0 = Math.floor((y - h) / WIRE_CELL);
    const y1 = Math.floor((y + h) / WIRE_CELL);
    const chunks: Uint8Array[] = [];
    let count = 0;
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const c = this.cells.get(cellKey(cx, cy));
        if (!c || c.items.size === 0) continue;
        if (count + c.items.size > maxItems) return { chunks, count };
        chunks.push(this.bytesOf(c));
        count += c.items.size;
      }
    }
    return { chunks, count };
  }
}
