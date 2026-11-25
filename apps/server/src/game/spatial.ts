/**
 * Uniform hash grids. Cell keys are integers so lookups avoid string building.
 */

const OFFSET = 32768;
const key = (cx: number, cy: number): number => (cx + OFFSET) * 65536 + (cy + OFFSET);

/**
 * Rebuilt every tick from snake bodies. Stores (owner, pointIndex) pairs in
 * flat arrays per cell.
 */
export class PointGrid {
  private readonly cells = new Map<number, number[]>();
  constructor(readonly cellSize: number) {}

  clear(): void {
    for (const arr of this.cells.values()) arr.length = 0;
  }

  insert(x: number, y: number, owner: number, index: number): void {
    const k = key(Math.floor(x / this.cellSize), Math.floor(y / this.cellSize));
    let arr = this.cells.get(k);
    if (!arr) {
      arr = [];
      this.cells.set(k, arr);
    }
    arr.push(owner, index);
  }

  /** Calls fn(owner, index) for every entry in cells overlapping the circle's bounding box. */
  query(x: number, y: number, r: number, fn: (owner: number, index: number) => void): void {
    const s = this.cellSize;
    const x0 = Math.floor((x - r) / s);
    const x1 = Math.floor((x + r) / s);
    const y0 = Math.floor((y - r) / s);
    const y1 = Math.floor((y + r) / s);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const arr = this.cells.get(key(cx, cy));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i += 2) fn(arr[i] as number, arr[i + 1] as number);
      }
    }
  }

  /** Drop empty cells occasionally so the map does not grow without bound. */
  compact(): void {
    for (const [k, arr] of this.cells) if (arr.length === 0) this.cells.delete(k);
  }
}

export interface Positioned {
  id: number;
  x: number;
  y: number;
}

interface Slot {
  cell: number;
  index: number;
}

/**
 * Incrementally maintained grid for pellets and orbs. Cells are dense arrays
 * with swap-remove, so add/remove are O(1) and queries scan contiguous memory.
 */
export class ItemGrid<T extends Positioned> {
  private readonly cells = new Map<number, T[]>();
  private readonly slots = new Map<number, Slot>();
  constructor(readonly cellSize: number) {}

  get size(): number {
    return this.slots.size;
  }

  private cellOf(x: number, y: number): number {
    return key(Math.floor(x / this.cellSize), Math.floor(y / this.cellSize));
  }

  add(item: T): void {
    const k = this.cellOf(item.x, item.y);
    let arr = this.cells.get(k);
    if (!arr) {
      arr = [];
      this.cells.set(k, arr);
    }
    this.slots.set(item.id, { cell: k, index: arr.length });
    arr.push(item);
  }

  remove(item: T): void {
    const slot = this.slots.get(item.id);
    if (!slot) return;
    const arr = this.cells.get(slot.cell);
    if (!arr) return;
    const last = arr.pop() as T;
    if (last !== item) {
      arr[slot.index] = last;
      (this.slots.get(last.id) as Slot).index = slot.index;
    }
    this.slots.delete(item.id);
  }

  /** Move an item that is already in the grid. */
  move(item: T, x: number, y: number): void {
    this.remove(item);
    item.x = x;
    item.y = y;
    this.add(item);
  }

  /**
   * Items within r of (x, y). Iterates backwards so `fn` may remove the
   * current item.
   */
  within(x: number, y: number, r: number, fn: (item: T) => void): void {
    const r2 = r * r;
    this.scan(x, y, r, (it) => {
      const dx = it.x - x;
      const dy = it.y - y;
      if (dx * dx + dy * dy <= r2) fn(it);
    });
  }

  /** Items in the axis-aligned box of half-size h around (x, y). Read-only callers. */
  inBox(x: number, y: number, h: number, fn: (item: T) => void): void {
    this.scan(x, y, h, (it) => {
      if (Math.abs(it.x - x) <= h && Math.abs(it.y - y) <= h) fn(it);
    });
  }

  private scan(x: number, y: number, r: number, fn: (item: T) => void): void {
    const s = this.cellSize;
    const x0 = Math.floor((x - r) / s);
    const x1 = Math.floor((x + r) / s);
    const y0 = Math.floor((y - r) / s);
    const y1 = Math.floor((y + r) / s);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const arr = this.cells.get(key(cx, cy));
        if (!arr) continue;
        for (let i = arr.length - 1; i >= 0; i--) {
          const it = arr[i];
          if (it) fn(it);
        }
      }
    }
  }
}
