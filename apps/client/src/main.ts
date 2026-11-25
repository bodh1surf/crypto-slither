import {
  SPEED_PER_TICK,
  TICK_MS,
  cents,
  formatUsd,
  BodyTracker,
  type OrbView,
  type PelletView,
  type ServerControl,
  type SnakeView,
  type Snapshot,
} from '@arena/shared';
import { AccountUi } from './account.js';
import { CashoutUi } from './cashout.js';
import { t } from './copy/index.js';
import { DesktopInput } from './input.js';
import { Interpolator } from './interp.js';
import { Net } from './net.js';
import { Predictor } from './predict.js';
import { Renderer } from './render.js';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};

const canvas = $<HTMLCanvasElement>('game');
const menu = $('menu');
const death = $('death');
const notice = $('notice');
const overlay = $('debug');
const nameInput = $<HTMLInputElement>('name');
const playBtn = $<HTMLButtonElement>('play');
const againBtn = $<HTMLButtonElement>('again');

document.title = t('title');
$('tagline').textContent = t('tagline');
$('controls').textContent = t('controlsDesktop');
nameInput.placeholder = t('namePlaceholder');
playBtn.textContent = t('play');
againBtn.textContent = t('playAgain');
nameInput.value = localStorage.getItem('name') ?? '';

const params = new URLSearchParams(location.search);
const lagMs = Math.max(0, Math.min(1000, Number(params.get('lag') ?? 0) || 0));
// Same origin by default (the Vite dev server proxies /ws to the game server).
const serverUrl =
  (import.meta.env['VITE_SERVER_URL'] as string | undefined) ??
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

const renderer = new Renderer(canvas);
const input = new DesktopInput(canvas);
const predictor = new Predictor();
const interp = new Interpolator();
const names = new Map<number, string>();

let selfId = 0;
let seq = 0;
let lastClientTick = performance.now();
let lastSnap: Snapshot | null = null;
let lastPellets: PelletView[] = [];
let lastOrbs: OrbView[] = [];
const tracker = new BodyTracker();
let divSamples: number[] = [];
let camX = 0;
let camY = 0;
let kicked = false;

function showNotice(text: string | null): void {
  notice.textContent = text ?? '';
  notice.hidden = text === null;
}

const net = new Net(
  serverUrl,
  {
    onOpen: () => showNotice(null),
    onClose: () => {
      if (kicked) return;
      showNotice(t('disconnected'));
      window.setTimeout(connect, 1500);
    },
    onControl: (m: ServerControl) => handleControl(m),
    onSnapshot: (s, at) => handleSnapshot(s, at),
  },
  lagMs,
);

function connect(): void {
  // The server resends every body as a keyframe after (re)connecting.
  tracker.clear();
  interp.clear();
  net.connect(nameInput.value || 'Anonymous', sessionStorage.getItem('token'));
}

const cashoutUi = new CashoutUi((m) => net.control(m));

function handleControl(m: ServerControl): void {
  cashoutUi.handle(m);
  switch (m.t) {
    case 'welcome':
      if (m.token) sessionStorage.setItem('token', m.token);
      else sessionStorage.removeItem('token');
      break;
    case 'spawned':
      selfId = m.snakeId;
      predictor.reset();
      menu.hidden = true;
      death.hidden = true;
      break;
    case 'died': {
      selfId = 0;
      predictor.reset();
      const killer = m.killer ?? '';
      const msg =
        m.reason === 'wall'
          ? t('diedWall')
          : m.reason === 'headOn'
            ? t('diedHeadOn', { killer })
            : m.reason === 'disconnect'
              ? t('diedDisconnect')
              : killer
                ? t('diedBody', { killer })
                : t('diedBodyUnknown');
      $('deathMsg').textContent = msg;
      $('deathValue').textContent = t('carried', { value: formatUsd(cents(BigInt(m.valueCents))) });
      death.hidden = false;
      break;
    }
    case 'cashedOut':
    case 'refunded': {
      // A full cashout or a refund ends our snake without a death.
      if (m.t === 'cashedOut' && m.remainingCents !== '0') break;
      selfId = 0;
      predictor.reset();
      if (m.t === 'cashedOut') {
        $('deathMsg').textContent = t('cashedOutTitle');
        $('deathValue').textContent = t('cashedOutMsg', {
          gross: formatUsd(cents(BigInt(m.grossCents))),
          rake: formatUsd(cents(BigInt(m.rakeCents))),
          net: formatUsd(cents(BigInt(m.netCents))),
        });
      } else {
        $('deathMsg').textContent = t('refundedTitle');
        $('deathValue').textContent = t('refundedMsg', {
          value: formatUsd(cents(BigInt(m.cents))),
        });
      }
      death.hidden = false;
      break;
    }

    case 'kicked':
      kicked = true;
      showNotice(
        m.reason === 'new_session'
          ? t('kickedNewSession')
          : m.reason === 'shutdown'
            ? t('kickedShutdown')
            : m.reason === 'rate_limited'
              ? t('kickedRateLimited')
              : t('kickedProtocol'),
      );
      if (m.reason === 'shutdown') {
        kicked = false; // allow auto-reconnect after a restart
      }
      break;
    case 'pong':
    case 'error':
      break;
  }
}

function handleSnapshot(s: Snapshot, at: number): void {
  lastSnap = s;
  if (s.pellets) lastPellets = s.pellets;
  if (s.orbs) lastOrbs = s.orbs;
  // v2 snapshots carry head-only deltas between keyframes; rebuild full bodies.
  const views = tracker.apply(s.snakes);
  for (const v of views) if (v.name) names.set(v.id, v.name);
  interp.push({ tick: s.tick, wallRadius: s.wallRadius, snakes: views }, at);
  if (s.selfId !== 0) {
    selfId = s.selfId;
    const own = views.find((x) => x.id === s.selfId);
    if (own) {
      const d = predictor.reconcile(own, s.ackSeq);
      if (d >= 0) divSamples.push(d);
    }
  }
}

/** Fixed 20 Hz client tick: sample input, send intent, predict. */
function clientTick(): void {
  lastClientTick = performance.now();
  if (selfId === 0) return;
  seq++;
  const intent = { seq, angle: input.angle, boost: input.boost };
  net.input(intent);
  predictor.step(intent);
}
window.setInterval(clientTick, TICK_MS);

window.setInterval(() => {
  if (divSamples.length === 0) return;
  const max = Math.max(...divSamples);
  net.control({ t: 'telemetry', divergencePx: max });
  divSamples = [];
}, 2000);

function frame(now: number): void {
  const remote = interp.snakesAt(now).filter((s) => s.id !== selfId);
  const snakes: SnakeView[] = [...remote];
  const st = predictor.state;
  if (st && selfId !== 0) {
    // Smooth own snake between the last two predicted ticks.
    const alpha = Math.min(1, (now - lastClientTick) / TICK_MS);
    const prev = predictor.prev ?? st;
    const pts = st.points.map((v, i) => {
      const p = prev.points[i];
      return p === undefined ? v : p + (v - p) * alpha;
    });
    const own = lastSnap?.snakes.find((x) => x.id === selfId);
    snakes.push({
      id: selfId,
      flags: own?.flags ?? 0,
      mass: st.mass,
      angle: st.angle,
      valueCents: own?.valueCents ?? 0n,
      points: pts,
    });
    camX = pts[0] ?? camX;
    camY = pts[1] ?? camY;
  }
  const snap = interp.latest;
  const ownView = lastSnap?.snakes.find((x) => x.id === selfId);
  cashoutUi.update(
    cents(ownView?.valueCents ?? 0n),
    lastSnap?.tick ?? 0,
    selfId !== 0 && ownView !== undefined,
  );
  renderer.draw({
    camX,
    camY,
    zoom: input.zoom,
    wallRadius: snap?.wallRadius ?? 0,
    snakes,
    selfId,
    pellets: lastPellets,
    orbs: lastOrbs,
    names,
    now,
  });
  const div = predictor.lastDivergencePx;
  const pxPerMs = SPEED_PER_TICK / TICK_MS;
  overlay.textContent =
    `rtt ${net.rttMs.toFixed(0)}ms${lagMs ? ` (+${lagMs * 2} sim)` : ''} | ` +
    `div ${div.toFixed(1)}px ≈ ${(div / pxPerMs).toFixed(0)}ms | ` +
    `srv tick ${((lastSnap?.tickCost ?? 0) / 10).toFixed(1)}ms | ` +
    `snakes ${snap?.snakes.length ?? 0} pellets ${lastPellets.length} gold ${lastOrbs.length}`;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function play(): void {
  localStorage.setItem('name', nameInput.value);
  net.control({ t: 'respawn' });
}
playBtn.addEventListener('click', play);
againBtn.addEventListener('click', play);
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') play();
});

// Money features exist only when the server has a database (it then serves /api/terms).
void fetch('/api/terms', { credentials: 'same-origin' })
  .then((r) => r.ok)
  .catch(() => false)
  .then(async (moneyEnabled) => {
    const account = new AccountUi(moneyEnabled);
    // Reconnect the game socket so the server sees the new identity (the socket auto-reconnects on close).
    account.onIdentityChange = () => net.close();
    cashoutUi.onBalanceChange = () => void account.refresh();
    await account.refresh();
    window.setInterval(() => void account.refresh(), 15_000);
  });

connect();
