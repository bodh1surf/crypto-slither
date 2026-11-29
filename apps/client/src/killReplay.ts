/**
 * Kill replay: the client keeps the last 3 seconds of what the player saw (about
 * 20 frames a second) and, on death, loops it in a small window on the death
 * screen. It only replays data the client already had, so it shows nothing new
 * about other players and needs nothing from the server.
 */
import type { SnakeView } from '@arena/shared';
import { Renderer, type Scene } from './render.js';

const KEEP_MS = 3000;
const EVERY_MS = 50;

type Frame = Omit<Scene, 'now' | 'selfAim'> & { at: number };

export class KillReplay {
  private frames: Frame[] = [];
  private lastAt = 0;
  private renderer: Renderer | null = null;
  private playing = 0;

  /** Called every rendered frame while alive. Keeps a compact copy every 50 ms. */
  record(scene: Scene): void {
    if (scene.now - this.lastAt < EVERY_MS || scene.selfId === 0) return;
    this.lastAt = scene.now;
    const snakes: SnakeView[] = scene.snakes.map((s) => ({
      ...s,
      points: Float32Array.from(s.points),
    }));
    this.frames.push({
      at: scene.now,
      camX: scene.camX,
      camY: scene.camY,
      zoom: scene.zoom,
      wallRadius: scene.wallRadius,
      snakes,
      selfId: scene.selfId,
      pellets: scene.pellets,
      orbs: scene.orbs,
      names: scene.names,
    });
    while (this.frames.length > 0 && scene.now - (this.frames[0]?.at ?? 0) > KEEP_MS) {
      this.frames.shift();
    }
  }

  /** Loop the last seconds on `canvas` until stop(). Returns false if there is too little to show. */
  play(canvas: HTMLCanvasElement): boolean {
    const frames = this.frames.slice();
    this.frames = [];
    this.stop();
    if (frames.length < 10) return false;
    this.renderer ??= new Renderer(canvas);
    const renderer = this.renderer;
    const start = performance.now();
    const span = (frames.length - 1) * EVERY_MS;
    const token = ++this.playing;
    const step = (now: number): void => {
      if (token !== this.playing || !canvas.isConnected || canvas.closest('[hidden]')) return;
      // Play, hold the last frame for a beat, then loop.
      const t = (now - start) % (span + 900);
      const i = Math.min(frames.length - 1, Math.floor(t / EVERY_MS));
      const f = frames[i] as Frame;
      renderer.draw({ ...f, zoom: f.zoom * 0.85, now });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return true;
  }

  stop(): void {
    this.playing++;
  }

  /** Forget the buffer (new life, cash-out, practice switch). */
  clear(): void {
    this.frames = [];
  }
}
