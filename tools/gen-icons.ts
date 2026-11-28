/**
 * Generates the PWA / home-screen icons (original artwork: a coiled violet snake
 * around a gold orb on the game's dark background). Pure Node: no image libraries.
 *
 *   pnpm exec tsx tools/gen-icons.ts
 */
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel(x, y);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function icon(size: number): Buffer {
  const c = size / 2;
  return png(size, (x, y) => {
    const u = (x - c) / c;
    const v = (y - c) / c;
    const r = Math.hypot(u, v);
    const a = Math.atan2(v, u);
    // Gold orb in the centre.
    if (r < 0.16) return [245, 197, 66];
    // Spiral snake body: r grows with angle.
    for (let turn = 0; turn < 3; turn++) {
      const target = 0.25 + ((a + Math.PI) / (2 * Math.PI) + turn) * 0.19;
      if (target < 0.86 && Math.abs(r - target) < 0.065) {
        // Violet snake, lighter towards the centre (Electric violet theme).
        const k = 1 - target;
        return [110 + Math.round(60 * k), 70 + Math.round(50 * k), 220 + Math.round(30 * k)];
      }
    }
    return [10, 8, 20];
  });
}

writeFileSync('apps/client/public/icon-192.png', icon(192));
writeFileSync('apps/client/public/icon-512.png', icon(512));
writeFileSync('apps/client/public/apple-touch-icon.png', icon(180));
console.log('icons written');
