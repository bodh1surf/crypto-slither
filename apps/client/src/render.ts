/**
 * Canvas2D renderer. Draws what the server says exists; the client never
 * decides positions of anything but its own predicted head.
 */
import {
  SNAKE_FLAG,
  bodyRadiusForMass,
  cents,
  formatUsd,
  skinByWire,
  type OrbView,
  type PelletView,
  type SnakeView,
} from '@arena/shared';
import { Rng } from '@arena/shared';
import { THEME } from './theme.js';

export interface Scene {
  camX: number;
  camY: number;
  zoom: number;
  wallRadius: number;
  snakes: SnakeView[];
  selfId: number;
  pellets: PelletView[];
  orbs: OrbView[];
  names: Map<number, string>;
  now: number;
  /** Where the player is steering (radians); own snake's eyes look there. */
  selfAim?: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
}

/** A short label that rises and fades in world space ("+$0.12" on a gold pickup). */
interface Floater {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}
const FLOAT_MS = 900;

/** Per-snake hue for the Classic skin, skipping the gold band (gold means money). */
const hueFor = (id: number): number => {
  const h = (id * 137.508) % 360;
  return h >= 28 && h <= 72 ? (h + 200) % 360 : h;
};
/** Pellet colours: a small curated set that sits well on violet, not a full rainbow. */
const PELLET_HUES = [262, 285, 312, 190, 168, 220] as const;

export class Renderer {
  private readonly ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private quality: 'high' | 'low' = 'high';
  private particles: Particle[] = [];
  private lastNow = 0;
  /** Cosmetic only: a fixed-seed PRNG so effects never touch Math.random. */
  private readonly fx = new Rng(0x5eed);
  private vignette: CanvasGradient | null = null;
  private floaters: Floater[] = [];
  /**
   * Dollar values above snakes and floating "+$" amounts. Always on in the game; the
   * dev clip recorder turns them off so marketing footage shows no money (TikTok rules).
   */
  showValues = true;
  /** Overrides the name shown on your own snake (the clip recorder uses "you"). */
  selfName: string | null = null;
  private shakeAmp = 0;
  private readonly calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  /** 'low': device-pixel ratio 1, no glow, no background grid (for slower devices). */
  setQuality(q: 'high' | 'low'): void {
    if (q === this.quality) return;
    this.quality = q;
    this.resize();
  }

  private resize(): void {
    this.dpr = this.quality === 'low' ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.vignette = null;
  }

  /** A burst of sparks in world space (death, cash-out). High quality only. */
  burst(x: number, y: number, colors: readonly string[], count: number): void {
    if (this.quality !== 'high') return;
    for (let i = 0; i < count; i++) {
      const a = this.fx.range(0, Math.PI * 2);
      const v = this.fx.range(1.5, 6);
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: 0,
        max: this.fx.range(500, 1000),
        color: colors[i % colors.length] ?? THEME.gold,
        size: this.fx.range(2, 5),
      });
    }
  }

  /** "+$0.12" rising above a world point (shown in both qualities: it is information). */
  floatText(x: number, y: number, text: string, color: string): void {
    if (!this.showValues) return;
    this.floaters.push({ x, y, text, color, life: 0 });
    if (this.floaters.length > 12) this.floaters.shift();
  }

  /** A brief camera shake (a kill, a death). Off when the player prefers reduced motion. */
  shake(strength: number): void {
    if (this.calm.matches) return;
    this.shakeAmp = Math.max(this.shakeAmp, strength);
  }

  private drawFloaters(dt: number, scale: number): void {
    if (this.floaters.length === 0) return;
    const { ctx } = this;
    const rise = this.calm.matches ? 0 : 40;
    ctx.font = `800 ${16 / scale}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 4 / scale;
    ctx.strokeStyle = THEME.bg0;
    const keep: Floater[] = [];
    for (const f of this.floaters) {
      f.life += dt;
      const k = f.life / FLOAT_MS;
      if (k >= 1) continue;
      const y = f.y - (rise * k) / scale;
      ctx.globalAlpha = 1 - k * k;
      ctx.strokeText(f.text, f.x, y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, y);
      keep.push(f);
    }
    ctx.globalAlpha = 1;
    this.floaters = keep;
  }

  private stepParticles(dt: number): void {
    const { ctx } = this;
    const keep: Particle[] = [];
    for (const p of this.particles) {
      p.life += dt;
      if (p.life >= p.max) continue;
      p.x += p.vx * (dt / 16);
      p.y += p.vy * (dt / 16);
      p.vx *= 0.96;
      p.vy *= 0.96;
      const k = 1 - p.life / p.max;
      ctx.globalAlpha = k;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.5 + k * 0.5), 0, Math.PI * 2);
      ctx.fill();
      keep.push(p);
    }
    ctx.globalAlpha = 1;
    this.particles = keep.length > 600 ? keep.slice(-600) : keep;
  }

  draw(s: Scene): void {
    const { ctx } = this;
    // Re-measure if the canvas changed size (window resize, or first shown after being hidden).
    if (this.canvas.clientWidth !== this.w || this.canvas.clientHeight !== this.h) this.resize();
    const scale = s.zoom * Math.min(1, Math.max(0.6, Math.min(this.w, this.h) / 900));
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = THEME.bg0;
    ctx.fillRect(0, 0, this.w, this.h);

    const high = this.quality === 'high';
    const dt = this.lastNow === 0 ? 16 : Math.min(50, s.now - this.lastNow);
    this.lastNow = s.now;

    ctx.save();
    ctx.translate(this.w / 2, this.h / 2);
    if (this.shakeAmp > 0.3) {
      ctx.translate(this.fx.range(-1, 1) * this.shakeAmp, this.fx.range(-1, 1) * this.shakeAmp);
      this.shakeAmp *= 0.86 ** (dt / 16);
    } else {
      this.shakeAmp = 0;
    }
    ctx.scale(scale, scale);
    ctx.translate(-s.camX, -s.camY);
    if (high) this.drawGrid(s, scale);
    this.drawWall(s);

    for (const p of s.pellets) {
      const hue = PELLET_HUES[Math.abs(Math.floor(p.x * 7 + p.y * 13)) % PELLET_HUES.length];
      const r = 3 + p.mass;
      if (high) {
        ctx.fillStyle = `hsl(${hue} 85% 65% / 0.09)`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = `hsl(${hue} 70% 66%)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const o of s.orbs) {
      const r = 6 + Math.min(10, Math.sqrt(Number(o.valueCents)) * 1.5);
      // Gold bobs gently and shines, so money reads differently from food.
      const y = high ? o.y + Math.sin(s.now / 320 + o.x * 0.013) * 2 : o.y;
      if (high) {
        ctx.fillStyle = THEME.goldHalo;
        ctx.beginPath();
        ctx.arc(o.x, y, r * 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = THEME.gold;
      ctx.beginPath();
      ctx.arc(o.x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (high) {
        ctx.fillStyle = THEME.goldDeep;
        ctx.beginPath();
        ctx.arc(o.x + r * 0.15, y + r * 0.2, r * 0.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = THEME.gold;
        ctx.beginPath();
        ctx.arc(o.x - r * 0.08, y - r * 0.1, r * 0.66, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = THEME.shine;
        ctx.beginPath();
        ctx.arc(o.x - r * 0.35, y - r * 0.38, r * 0.28, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Draw others first, self on top.
    const ordered = [...s.snakes].sort(
      (a, b) => (a.id === s.selfId ? 1 : 0) - (b.id === s.selfId ? 1 : 0),
    );
    for (const sn of ordered) {
      if (high && (sn.flags & SNAKE_FLAG.boosting) !== 0) this.boostTrail(sn);
      this.drawSnake(sn, s);
    }
    if (high) this.stepParticles(dt);
    this.drawFloaters(dt, scale);

    ctx.restore();

    if (high) {
      this.vignette ??= (() => {
        const g = ctx.createRadialGradient(
          this.w / 2,
          this.h / 2,
          Math.min(this.w, this.h) * 0.35,
          this.w / 2,
          this.h / 2,
          Math.max(this.w, this.h) * 0.75,
        );
        g.addColorStop(0, 'rgba(0, 0, 0, 0)');
        g.addColorStop(1, THEME.vignette);
        return g;
      })();
      ctx.fillStyle = this.vignette;
      ctx.fillRect(0, 0, this.w, this.h);
    }
  }

  /** Sparks shed from the tail while boosting. */
  private boostTrail(sn: SnakeView): void {
    const n = sn.points.length >> 1;
    if (n < 2) return;
    const tx = sn.points[(n - 1) * 2] as number;
    const ty = sn.points[(n - 1) * 2 + 1] as number;
    const skin = skinByWire(sn.skin ?? 0);
    const hue = skin.hueA < 0 ? hueFor(sn.id) : skin.hueA;
    for (let i = 0; i < 2; i++) {
      this.particles.push({
        x: tx + this.fx.range(-6, 6),
        y: ty + this.fx.range(-6, 6),
        vx: this.fx.range(-0.6, 0.6),
        vy: this.fx.range(-0.6, 0.6),
        life: 0,
        max: this.fx.range(300, 600),
        color: `hsl(${hue} 90% 66%)`,
        size: this.fx.range(1.5, 3.5),
      });
    }
  }

  private drawGrid(s: Scene, scale: number): void {
    const { ctx } = this;
    const step = 80;
    const halfW = this.w / 2 / scale;
    const halfH = this.h / 2 / scale;
    const x0 = Math.floor((s.camX - halfW) / step) * step;
    const y0 = Math.floor((s.camY - halfH) / step) * step;
    ctx.strokeStyle = THEME.grid;
    ctx.lineWidth = 1 / scale;
    ctx.beginPath();
    for (let x = x0; x < s.camX + halfW; x += step) {
      ctx.moveTo(x, s.camY - halfH);
      ctx.lineTo(x, s.camY + halfH);
    }
    for (let y = y0; y < s.camY + halfH; y += step) {
      ctx.moveTo(s.camX - halfW, y);
      ctx.lineTo(s.camX + halfW, y);
    }
    ctx.stroke();
  }

  private drawWall(s: Scene): void {
    const { ctx } = this;
    // Darken outside the wall.
    ctx.save();
    ctx.beginPath();
    ctx.rect(s.camX - 1e5, s.camY - 1e5, 2e5, 2e5);
    ctx.arc(0, 0, s.wallRadius, 0, Math.PI * 2, true);
    ctx.fillStyle = THEME.outsideWall;
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(0, 0, s.wallRadius, 0, Math.PI * 2);
    if (this.quality === 'high') {
      // An energy barrier: wide soft glow, a pulsing band, then a hard core line.
      const pulse = 0.75 + 0.25 * Math.sin(s.now / 260);
      ctx.strokeStyle = THEME.wallGlow;
      ctx.globalAlpha = 0.18 * pulse;
      ctx.lineWidth = 34;
      ctx.stroke();
      ctx.globalAlpha = 0.35 * pulse;
      ctx.lineWidth = 14;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = THEME.wall;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = THEME.wallCore;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      ctx.strokeStyle = THEME.wall;
      ctx.lineWidth = 6;
      ctx.stroke();
    }
  }

  /** Draw snakes on a transparent canvas with no labels (lobby decoration). */
  drawFree(snakes: SnakeView[], now: number): void {
    const { ctx } = this;
    if (this.w === 0 || this.canvas.clientWidth !== this.w) this.resize();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const scene: Scene = {
      camX: 0,
      camY: 0,
      zoom: 1,
      wallRadius: 0,
      snakes: [],
      selfId: 0,
      pellets: [],
      orbs: [],
      names: new Map(),
      now,
    };
    for (const sn of snakes) this.drawSnake(sn, scene, false);
  }

  /** Lobby preview: one gently waving snake in the given skin, no labels, transparent background. */
  drawPreview(skinWire: number, now: number): void {
    const { ctx } = this;
    if (this.w === 0) this.resize();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const n = 40;
    const pts: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = this.w * 0.84 - (i / (n - 1)) * this.w * 0.68;
      const y = this.h / 2 + Math.sin(i * 0.18 - now / 320) * this.h * 0.14;
      pts.push(x, y);
    }
    const angle = Math.atan2(
      (pts[1] as number) - (pts[3] as number),
      (pts[0] as number) - (pts[2] as number),
    );
    const scene: Scene = {
      camX: 0,
      camY: 0,
      zoom: 1,
      wallRadius: 0,
      snakes: [],
      selfId: 0,
      pellets: [],
      orbs: [],
      names: new Map(),
      now,
    };
    this.drawSnake(
      { id: 7, flags: 0, mass: 12, angle, valueCents: 0n, points: pts, skin: skinWire },
      scene,
      false,
    );
  }

  private drawSnake(sn: SnakeView, s: Scene, labels = true): void {
    const { ctx } = this;
    const pts = sn.points;
    const n = pts.length >> 1;
    if (n === 0) return;
    const r = bodyRadiusForMass(sn.mass);
    const skin = skinByWire(sn.skin ?? 0);
    // Classic uses a per-snake colour; other skins have fixed hues.
    const hue = skin.hueA < 0 ? hueFor(sn.id) : skin.hueA;
    const hueB = skin.hueB < 0 ? hue : skin.hueB;
    const prot = (sn.flags & SNAKE_FLAG.protected) !== 0;
    const alpha = prot
      ? 0.35 + 0.25 * Math.sin(s.now / 80)
      : (sn.flags & SNAKE_FLAG.disconnected) !== 0
        ? 0.5
        : 1;

    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if ((sn.flags & SNAKE_FLAG.boosting) !== 0) {
      ctx.shadowColor = `hsl(${hue} 90% 60%)`;
      ctx.shadowBlur = 20;
    }
    ctx.strokeStyle = `hsl(${hue} 70% 45%)`;
    ctx.lineWidth = r * 2;
    ctx.beginPath();
    ctx.moveTo(pts[0] as number, pts[1] as number);
    for (let i = 1; i < n; i++) ctx.lineTo(pts[i * 2] as number, pts[i * 2 + 1] as number);
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (this.quality === 'high' && n > 2) {
      // Scales: shaded discs from tail to head, so each one overlaps the one behind it.
      const d = Math.hypot(
        (pts[2] as number) - (pts[0] as number),
        (pts[3] as number) - (pts[1] as number),
      );
      const step = Math.max(1, Math.round((r * 0.75) / Math.max(1, d)));
      for (let i = n - 1; i > 0; i -= step) {
        const x = pts[i * 2] as number;
        const y = pts[i * 2 + 1] as number;
        const h = skin.stripe > 0 && Math.floor(i / skin.stripe) % 2 === 1 ? hueB : hue;
        ctx.fillStyle = `hsl(${h} 68% 42%)`;
        ctx.beginPath();
        ctx.arc(x, y, r * 0.98, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `hsl(${h} 78% 58%)`;
        ctx.beginPath();
        ctx.arc(x - r * 0.12, y - r * 0.16, r * 0.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `hsla(${h} 90% 80% / 0.35)`;
        ctx.beginPath();
        ctx.arc(x - r * 0.3, y - r * 0.38, r * 0.25, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.strokeStyle = `hsl(${hue} 75% 60%)`;
      ctx.lineWidth = r * 1.2;
      ctx.stroke();
    }
    if (skin.stripe > 0 && this.quality !== 'high') {
      // Stripes: every other run of `stripe` segments in the second hue.
      ctx.strokeStyle = `hsl(${hueB} 80% 58%)`;
      ctx.beginPath();
      for (let i = skin.stripe; i < n - 1; i += skin.stripe * 2) {
        ctx.moveTo(pts[i * 2] as number, pts[i * 2 + 1] as number);
        for (let k = 1; k <= skin.stripe && i + k < n; k++) {
          ctx.lineTo(pts[(i + k) * 2] as number, pts[(i + k) * 2 + 1] as number);
        }
      }
      ctx.stroke();
    }

    // Head and eyes.
    const hx = pts[0] as number;
    const hy = pts[1] as number;
    ctx.fillStyle = `hsl(${hue} 75% 62%)`;
    ctx.beginPath();
    ctx.arc(hx, hy, r * 1.05, 0, Math.PI * 2);
    ctx.fill();
    const ex = Math.cos(sn.angle);
    const ey = Math.sin(sn.angle);
    const look = sn.id === s.selfId && s.selfAim !== undefined ? s.selfAim : sn.angle;
    const lx = Math.cos(look);
    const ly = Math.sin(look);
    for (const side of [-1, 1]) {
      const px = hx + ex * r * 0.4 - ey * side * r * 0.45;
      const py = hy + ey * r * 0.4 + ex * side * r * 0.45;
      ctx.fillStyle = THEME.eyeWhite;
      ctx.beginPath();
      ctx.arc(px, py, r * 0.32, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = THEME.pupil;
      ctx.beginPath();
      ctx.arc(px + lx * r * 0.13, py + ly * r * 0.13, r * 0.16, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Cashout ring: only sent to players near this snake.
    if ((sn.flags & SNAKE_FLAG.cashingOut) !== 0) {
      ctx.strokeStyle = THEME.gold;
      ctx.lineWidth = 4;
      ctx.setLineDash([10, 8]);
      ctx.lineDashOffset = -s.now / 30;
      ctx.beginPath();
      ctx.arc(hx, hy, r * 2.6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (!labels) return;
    ctx.textAlign = 'center';
    if (this.showValues) {
      // Gross carried value above the snake, visible to everyone in view.
      ctx.font = 'bold 18px system-ui, sans-serif';
      ctx.fillStyle = THEME.gold;
      ctx.fillText(formatUsd(cents(sn.valueCents)), hx, hy - r - 26);
    }
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillStyle = THEME.text;
    const name = sn.id === s.selfId && this.selfName !== null ? this.selfName : s.names.get(sn.id);
    ctx.fillText(name ?? '', hx, hy - r - 10);
  }
}
