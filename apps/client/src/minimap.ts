/**
 * Minimap: top-left corner. Wall and player dots, delayed 2.5 s by the
 * server; a crown on the highest carried value, with no numbers. Collapses to
 * a button on touch devices.
 */
import type { MinimapFrame } from '@arena/shared';
import { t } from './copy/index.js';
import { THEME } from './theme.js';

const SIZE = 150;

export class Minimap {
  private readonly canvas: HTMLCanvasElement;
  private readonly toggle: HTMLButtonElement;
  private readonly ctx: CanvasRenderingContext2D;
  private frame: MinimapFrame | null = null;
  private collapsed: boolean;
  private enabled = true;

  constructor(touch: boolean) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'minimap';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = SIZE * dpr;
    this.canvas.height = SIZE * dpr;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    this.ctx = ctx;
    ctx.scale(dpr, dpr);
    this.toggle = document.createElement('button');
    this.toggle.className = 'minimap-toggle';
    this.toggle.textContent = '◎';
    this.toggle.setAttribute('aria-label', t('minimapToggle'));
    // Remembered per browser; the first time, it starts collapsed on mobile.
    const saved = localStorage.getItem('minimapCollapsed');
    this.collapsed = saved === null ? touch : saved === '1';
    this.toggle.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      localStorage.setItem('minimapCollapsed', this.collapsed ? '1' : '0');
      this.apply();
    });
    document.body.append(this.canvas, this.toggle);
    this.apply();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.apply();
  }

  private apply(): void {
    this.canvas.hidden = !this.enabled || this.collapsed;
    this.toggle.hidden = !this.enabled;
  }

  update(f: MinimapFrame): void {
    this.frame = f;
    if (this.canvas.hidden) return;
    const { ctx } = this;
    const r = SIZE / 2 - 4;
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = THEME.minimapBg;
    ctx.beginPath();
    ctx.arc(SIZE / 2, SIZE / 2, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = THEME.minimapFrame;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = THEME.wall;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(SIZE / 2, SIZE / 2, r - 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = THEME.minimapDot;
    const n = f.dots.length >> 1;
    for (let i = 0; i < n; i++) {
      const x = SIZE / 2 + (f.dots[i * 2] as number) * r;
      const y = SIZE / 2 + (f.dots[i * 2 + 1] as number) * r;
      ctx.fillRect(x - 1, y - 1, 2, 2);
    }
    if (f.crown >= 0 && f.crown < n) {
      const x = SIZE / 2 + (f.dots[f.crown * 2] as number) * r;
      const y = SIZE / 2 + (f.dots[f.crown * 2 + 1] as number) * r;
      ctx.font = '14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = THEME.gold;
      ctx.fillText('♛', x, y - 3);
    }
  }

  get latest(): MinimapFrame | null {
    return this.frame;
  }
}
