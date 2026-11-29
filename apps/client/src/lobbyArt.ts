/**
 * Decorative snakes that roam slowly behind the lobby cards, drawn with the game
 * renderer so they look exactly like in-game snakes. Purely cosmetic: a fixed-seed
 * local PRNG (no Math.random), nothing sent to the server. Paused while the lobby
 * is hidden and when the player prefers reduced motion.
 */
import { Rng, SKINS, type SnakeView } from '@arena/shared';

/** Skins that sit well on the violet theme (no Toxic green; gold means money). */
const LOBBY_SKINS = SKINS.filter((s) => ['royal', 'glacier', 'mint', 'ember'].includes(s.id));
import { Renderer } from './render.js';

interface Roamer {
  x: number;
  y: number;
  angle: number;
  speed: number;
  phase: number;
  wobble: number;
  skin: number;
  mass: number;
  trail: number[];
}

const SPACING = 6;
const LENGTH = 70;

export function startLobbyArt(canvas: HTMLCanvasElement): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const renderer = new Renderer(canvas);
  const rng = new Rng(20261128);
  const w = (): number => canvas.clientWidth || window.innerWidth;
  const h = (): number => canvas.clientHeight || window.innerHeight;
  const roamers: Roamer[] = Array.from({ length: 5 }, (_, i) => {
    const x = rng.range(0, w());
    const y = rng.range(0, h());
    const angle = rng.range(-Math.PI, Math.PI);
    const trail: number[] = [];
    for (let k = 0; k < LENGTH; k++) {
      trail.push(x - Math.cos(angle) * k * SPACING, y - Math.sin(angle) * k * SPACING);
    }
    return {
      x,
      y,
      angle,
      speed: rng.range(0.9, 1.6),
      phase: rng.range(0, Math.PI * 2),
      wobble: rng.range(0.0006, 0.0013),
      skin: (LOBBY_SKINS[i % LOBBY_SKINS.length] ?? SKINS[0])?.wireId ?? 0,
      mass: rng.range(30, 120),
      trail,
    };
  });

  let last = performance.now();
  const step = (now: number): void => {
    const dt = Math.min(50, now - last);
    last = now;
    if (!canvas.closest('[hidden]')) {
      for (const r of roamers) {
        // Gentle meandering, and a steady pull back towards the screen when near an edge.
        r.angle +=
          (Math.sin(now * r.wobble + r.phase) * 0.03 +
            Math.sin(now * r.wobble * 2.7 + r.phase * 1.7) * 0.02) *
          (dt / 16);
        const margin = 120;
        if (r.x < -margin || r.x > w() + margin || r.y < -margin || r.y > h() + margin) {
          const toCentre = Math.atan2(h() / 2 - r.y, w() / 2 - r.x);
          let diff = toCentre - r.angle;
          diff = Math.atan2(Math.sin(diff), Math.cos(diff));
          r.angle += diff * 0.04;
        }
        r.x += Math.cos(r.angle) * r.speed * (dt / 16);
        r.y += Math.sin(r.angle) * r.speed * (dt / 16);
        const hx = r.trail[0] ?? r.x;
        const hy = r.trail[1] ?? r.y;
        if (Math.hypot(r.x - hx, r.y - hy) >= SPACING) {
          r.trail.unshift(r.x, r.y);
          r.trail.length = LENGTH * 2;
        }
      }
      const views: SnakeView[] = roamers.map((r, i) => ({
        id: 900 + i,
        flags: 0,
        mass: r.mass,
        angle: r.angle,
        valueCents: 0n,
        points: [r.x, r.y, ...r.trail],
        skin: r.skin,
      }));
      renderer.drawFree(views, now);
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
