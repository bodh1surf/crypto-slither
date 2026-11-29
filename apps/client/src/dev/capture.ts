/**
 * DEVELOPMENT ONLY: record practice-mode gameplay clips for marketing.
 *
 *   http://localhost:5173/?capture=60                 record 60 s of practice, autopilot steering
 *   &level=normal|training|real                        practice difficulty (default real)
 *   &zoom=1.4                                          camera zoom (bigger snakes in a portrait frame)
 *   &name=clip                                         file name prefix
 *   &spectate=1                                        after the first death, follow the biggest snake
 *   &risk=1                                            once big, take more chances (for "fail" clips)
 *   &pilot=0                                           no autopilot: you play, it records
 *
 * Use a portrait browser size (for example 1080x1920) so the canvas is already 9:16.
 * Only the game canvas is recorded, never the page around it, and dollar values are
 * hidden, so clips show no money (TikTok treats real-money games as gambling).
 * The clip (H.264 MP4 where the browser supports it) is saved by the Vite dev server to
 * data/captures/ (see vite.config.ts).
 */
import type { Renderer } from '../render.js';
import { Autopilot, type DevView } from './autopilot.js';

export interface CaptureDeps {
  params: URLSearchParams;
  canvas: HTMLCanvasElement;
  renderer: Renderer;
  steer: { angle: number | null; zoom: number | null; boost: boolean | null };
  view: () => DevView;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => window.setTimeout(r, ms));
const status = (text: string): void => {
  document.title = `capture: ${text}`;
  console.info(`[capture] ${text}`);
};

async function waitFor(check: () => boolean, ms = 20_000): Promise<boolean> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (check()) return true;
    await sleep(100);
  }
  return false;
}

export async function startCapture(d: CaptureDeps): Promise<void> {
  const seconds = Math.max(3, Math.min(300, Number(d.params.get('capture')) || 30));
  const name = (d.params.get('name') ?? 'clip').replace(/[^a-z0-9_-]/gi, '_').slice(0, 40);
  const level = d.params.get('level') ?? 'real';
  const zoom = Number(d.params.get('zoom'));
  d.renderer.showValues = false;
  d.renderer.selfName = d.params.get('you') ?? 'you';
  if (zoom > 0) d.steer.zoom = Math.max(0.6, Math.min(2.5, zoom));
  localStorage.setItem('tutorialDone', '1');
  localStorage.setItem('practiceDifficulty', level);

  // Start practice: the button appears once the server's flags are loaded.
  const practice = (): HTMLButtonElement | null => document.querySelector('#practice');
  if (!(await waitFor(() => practice()?.hidden === false))) {
    status('practice is not available on this server');
    return;
  }
  // The level picker reads localStorage on load; pick the level explicitly to be sure.
  const levelBtn = [...document.querySelectorAll<HTMLButtonElement>('#practiceLevel button')].find(
    (b) => b.textContent?.toLowerCase().startsWith(level === 'real' ? 'real' : level),
  );
  levelBtn?.click();
  practice()?.click();
  if (!(await waitFor(() => d.view().alive))) {
    status('the snake did not spawn');
    return;
  }

  const pilot = new Autopilot(Number(d.params.get('risk')) || 0);
  const autopilot = d.params.get('pilot') !== '0';
  const steerTimer = window.setInterval(() => {
    const v = d.view();
    if (!autopilot) {
      pilot.steer(v); // still measured for the timeline, but you steer
      return;
    }
    d.steer.angle = v.alive ? pilot.steer(v) : null;
    d.steer.boost = v.alive ? pilot.boost : null;
  }, 50);
  // A timeline next to the clip (every 250 ms), so an editor can find the action.
  const timeline: { t: number; alive: boolean; mass: number; near: number; boost: boolean }[] = [];
  let recStart = 0;
  // Keep playing: after a death, play again (or watch the biggest snake with &spectate=1).
  let deaths = 0;
  let handled = false; // one click per death (the panel stays up until it is used)
  const lifeTimer = window.setInterval(() => {
    if (d.view().alive) {
      handled = false;
      return;
    }
    const death = document.querySelector<HTMLElement>('#death');
    if (!death || death.hidden || handled) return;
    handled = true;
    deaths++;
    const button =
      d.params.get('spectate') === '1'
        ? document.querySelector<HTMLButtonElement>('#spectate')
        : document.querySelector<HTMLButtonElement>('#again');
    window.setTimeout(() => button?.click(), 1200);
  }, 400);

  await sleep(1200); // let the camera settle after spawning
  // H.264 MP4 first: video editors (Blender included) can't open MediaRecorder's WebM,
  // which has no duration or seek index.
  const mime = [
    'video/mp4;codecs=avc1.640028',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm',
  ].find((m) => MediaRecorder.isTypeSupported(m));
  if (!mime) {
    status('this browser cannot record video');
    return;
  }
  const rec = new MediaRecorder(d.canvas.captureStream(30), {
    mimeType: mime,
    videoBitsPerSecond: 16_000_000,
  });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const stopped = new Promise<void>((r) => (rec.onstop = () => r()));
  rec.start(1000);
  recStart = performance.now();
  const sampler = window.setInterval(() => {
    const v = d.view();
    timeline.push({
      t: Math.round(performance.now() - recStart) / 1000,
      alive: v.alive,
      mass: Math.round(v.mass),
      near: pilot.near,
      boost: autopilot ? pilot.boost : false,
    });
  }, 250);
  status(`recording ${seconds}s (${d.canvas.width}x${d.canvas.height}, ${mime})`);
  await sleep(seconds * 1000);
  rec.stop();
  await stopped;
  window.clearInterval(sampler);
  window.clearInterval(steerTimer);
  window.clearInterval(lifeTimer);
  d.steer.angle = null;
  d.steer.boost = null;

  const blob = new Blob(chunks, { type: mime });
  status(`uploading ${(blob.size / 1e6).toFixed(1)} MB`);
  const r = await fetch(`/__capture?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    body: blob,
  });
  const saved = (await r.json().catch(() => ({}))) as { file?: string };
  if (r.ok && saved.file) {
    const base =
      saved.file
        .split(/[\\/]/)
        .pop()
        ?.replace(/\.\w+$/, '') ?? name;
    await fetch(`/__capture?name=${encodeURIComponent(base)}&kind=timeline`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deaths, timeline }),
    });
  }
  status(r.ok ? `saved ${saved.file ?? ''} (${deaths} deaths)` : `upload failed: ${r.status}`);
}
