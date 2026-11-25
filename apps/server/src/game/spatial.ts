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

/** Incrementally maintained grid for pellets and orbs. */
export class ItemGrid<T extends Positioned> {
  private readonly cells = new Map<number, Map<number, T>>();
  constructor(readonly cellSize: number) {}

  private cellOf(x: number, y: number): number {
    return key(Math.floor(x / this.cellSize), Math.floor(y / this.cellSize));
  }

  add(item: T): void {
    const k = this.cellOf(item.x, item.y);
    let m = this.cells.get(k);
    if (!m) {
      m = new Map();
      this.cells.set(k, m);
    }
    m.set(item.id, item);
  }

  remove(item: T): void {
    const k = this.cellOf(item.x, item.y);
    const m = this.cells.get(k);
    if (!m) return;
    m.delete(item.id);
    if (m.size === 0) this.cells.delete(k);
  }

  /** Move an item that is already in the grid. */
  move(item: T, x: number, y: number): void {
    this.remove(item);
    item.x = x;
    item.y = y;
    this.add(item);
  }

  /** Items whose position lies within r of (x, y). */
  within(x: number, y: number, r: number, fn: (item: T) => void): void {
    const s = this.cellSize;
    const r2 = r * r;
    const x0 = Math.floor((x - r) / s);
    const x1 = Math.floor((x + r) / s);
    const y0 = Math.floor((y - r) / s);
    const y1 = Math.floor((y + r) / s);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const m = this.cells.get(key(cx, cy));
        if (!m) continue;
        for (const it of m.values()) {
          const dx = it.x - x;
          const dy = it.y - y;
          if (dx * dx + dy * dy <= r2) fn(it);
        }
      }
    }
  }
}
