import {
  SPEED_PER_TICK,
  TICK_MS,
  cents,
  formatUsd,
  BodyTracker,
  Rng,
  type OrbView,
  type PelletView,
  type ServerControl,
  type SnakeView,
  type Snapshot,
} from '@arena/shared';
import { AccountUi } from './account.js';
import { sfx, unlockAudioOnFirstGesture } from './audio.js';
import { Minimap } from './minimap.js';
import './styles/tokens.css';
// Light is the default theme (set on <html>); ?theme=refined|gold|neon previews the others.
{
  const theme = new URLSearchParams(location.search).get('theme');
  if (theme && /^(refined|gold|neon|light|dark)$/.test(theme))
    document.documentElement.dataset.theme = theme;
}
import './styles/app.css';
import './styles/lobby.css';
import { getSettings, onSettings } from './settings.js';
import { startLobbyArt } from './lobbyArt.js';
import { icon } from './icons.js';
import { TouchInput, useTouch } from './touch.js';
import { CashoutUi } from './cashout.js';
import { t } from './copy/index.js';
import type { CopyKey } from './copy/en.js';
import { DesktopInput } from './input.js';
import { Interpolator } from './interp.js';
import { Net } from './net.js';
import { Predictor } from './predict.js';
import { Renderer, type Scene } from './render.js';
import { KillReplay } from './killReplay.js';
import { THEME } from './theme.js';
import { Hud } from './hud.js';
import { Dms } from './dms.js';
import { maybeShowTutorial } from './tutorial.js';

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
onSettings((s) => {
  overlay.hidden = !s.showStats;
});
const nameInput = $<HTMLInputElement>('name');
const playBtn = $<HTMLButtonElement>('play');
const againBtn = $<HTMLButtonElement>('again');

setTitle(t('titleLobby'));
$('practiceBanner').textContent = t('practiceBanner');
$('landscape').textContent = t('landscape');
$('depositCta').textContent = t('depositCta');
$('tagline').textContent = t('tagline');
$('replayTag').textContent = t('replayTag');
$('deathTip').textContent = t('deathTip');

nameInput.placeholder = t('namePlaceholder');
playBtn.textContent = t('play');
playBtn.prepend(icon('play'));
againBtn.textContent = t('playAgain');
nameInput.value = localStorage.getItem('name') ?? '';

const params = new URLSearchParams(location.search);
const lagMs = Math.max(0, Math.min(1000, Number(params.get('lag') ?? 0) || 0));
// Same origin by default (the Vite dev server proxies /ws to the game server).
const serverUrl =
  (import.meta.env['VITE_SERVER_URL'] as string | undefined) ??
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

const renderer = new Renderer(canvas);
onSettings((s) => renderer.setQuality(s.quality));
const desktop = new DesktopInput(canvas);
const touchMode = useTouch();
const touch = touchMode ? new TouchInput(canvas, t('boost')) : null;
/** Development clip recorder (?capture): it may take over steering and zoom. */
const devSteer: { angle: number | null; zoom: number | null; boost: boolean | null } = {
  angle: null,
  zoom: null,
  boost: null,
};
/** Steering source: the floating joystick on touch devices, the cursor otherwise. */
const input = {
  get angle(): number {
    return devSteer.angle ?? (touch ? touch.angle : desktop.angle);
  },
  get boost(): boolean {
    return devSteer.boost ?? (touch ? touch.boost : desktop.boost);
  },
  get zoom(): number {
    return devSteer.zoom ?? (touch ? touch.zoom : desktop.zoom);
  },
};
if (import.meta.env.DEV && params.has('capture')) {
  // A hidden browser tab pauses animation frames; the recorder needs a steady 30 fps.
  window.requestAnimationFrame = (cb) => window.setTimeout(() => cb(performance.now()), 33);
  void import('./dev/capture.js').then((m) =>
    m.startCapture({ params, canvas, renderer, steer: devSteer, view: devView }),
  );
}
document.body.classList.toggle('touch', touchMode);
$('controls').textContent = touchMode ? t('controlsTouchTip') : t('controlsDesktop');
const minimap = new Minimap(touchMode);
unlockAudioOnFirstGesture();
// A soft tick on button presses (respects the volume setting).
document.addEventListener('click', (e) => {
  if (e.target instanceof Element && e.target.closest('button')) sfx.click();
});
let inPractice = false;
const predictor = new Predictor();
const interp = new Interpolator();
const names = new Map<number, string>();

let selfId = 0;
/** While dead and spectating: the snake the camera follows (0 = none). */
let spectateId = 0;
const spectateBar = $('spectateBar');
const endSpectate = (): void => {
  spectateId = 0;
  spectateBar.hidden = true;
};
let seq = 0;
let lastClientTick = performance.now();
let lastSnap: Snapshot | null = null;
let lastPellets: PelletView[] = [];
let lastOrbs: OrbView[] = [];
const tracker = new BodyTracker();
let divSamples: number[] = [];
let massZoom = 1;
let aliveSince: number | null = null;
const hud = new Hud();
const killReplay = new KillReplay();
let camX = 0;
let camY = 0;
let kicked = false;

function showNotice(text: string | null, retry?: () => void): void {
  notice.replaceChildren(text ?? '');
  notice.hidden = text === null;
  if (retry) {
    // A real button, so a keyboard or screen reader can retry too.
    const b = document.createElement('button');
    b.className = 'secondary small';
    b.textContent = t('retryNow');
    b.onclick = retry;
    notice.append(' ', b);
  }
}

/** The tab title follows what you are doing (the dev clip recorder uses the title itself). */
function setTitle(text: string): void {
  if (!new URLSearchParams(location.search).has('capture')) document.title = text;
}

// Reconnect with backoff (about 1.5 s, 3 s, 5 s, then every 10 s) and a visible countdown.
// Each wait is jittered by up to 25% so players dropped by one restart don't retry in waves.
const RETRY_STEPS_MS = [1500, 3000, 5000, 10_000];
const jitter = new Rng(Math.floor(performance.now() * 1000) >>> 0);
let retries = 0;
let retryTimer: number | null = null;
/** Set when we close the socket on purpose (sign-in or sign-out): reconnect at once, quietly. */
let quietReconnect = false;
function retryNow(): void {
  if (retryTimer !== null) window.clearInterval(retryTimer);
  retryTimer = null;
  showNotice(t('reconnecting'));
  connect();
}
function scheduleReconnect(): void {
  if (retryTimer !== null) window.clearInterval(retryTimer);
  const step = RETRY_STEPS_MS[Math.min(retries, RETRY_STEPS_MS.length - 1)] ?? 10_000;
  const wait = step * jitter.range(0.75, 1.25);
  retries++;
  const at = performance.now() + wait;
  let shown = -1;
  const tick = (): void => {
    const left = Math.ceil((at - performance.now()) / 1000);
    if (left <= 0) return retryNow();
    if (left !== shown) showNotice(t('reconnectIn', { s: String(left) }), retryNow);
    shown = left;
  };
  tick();
  retryTimer = window.setInterval(tick, 250);
}

const net = new Net(
  serverUrl,
  {
    onOpen: () => showNotice(null),
    onClose: () => {
      if (kicked) return;
      if (quietReconnect) {
        quietReconnect = false;
        retryNow();
        return;
      }
      scheduleReconnect();
    },
    onControl: (m: ServerControl) => handleControl(m),
    onSnapshot: (s, at) => handleSnapshot(s, at),
    onMinimap: (f) => minimap.update(f),
  },
  lagMs,
);

function connect(): void {
  // The server resends every body as a keyframe after (re)connecting.
  tracker.clear();
  interp.clear();
  net.connect(nameInput.value || 'Anonymous', sessionStorage.getItem('token'));
}

const cashoutUi = new CashoutUi((m) => net.control(m), touchMode);
/** Practice difficulty of the arena we are in (from the server), for the level-up hint. */
let arenaDifficulty: string | undefined;
/** Count finished Training runs; after a few, the lobby suggests Normal. */
function noteRunEnded(): void {
  if (!inPractice || arenaDifficulty !== 'training') return;
  localStorage.setItem('trainingRuns', String(Number(localStorage.getItem('trainingRuns')) + 1));
}

function handleControl(m: ServerControl): void {
  cashoutUi.handle(m);
  switch (m.t) {
    case 'welcome':
      retries = 0; // a real session, not just an open socket: the backoff starts over
      refreshFlags();
      if (m.token) sessionStorage.setItem('token', m.token);
      else sessionStorage.removeItem('token');
      break;
    case 'spawned':
      setTitle(
        inPractice
          ? t('titlePractice')
          : t('titleGame', {
              stake: (TIER_BUTTONS.find((x) => x.id === currentTier) ?? TIER_BUTTONS[0]).label,
            }),
      );
      killReplay.stop();
      killReplay.clear();
      endSpectate();
      aliveSince = performance.now();
      selfId = m.snakeId;
      predictor.reset();
      menu.hidden = true;
      death.hidden = true;
      break;
    case 'arena':
      inPractice = m.practice;
      arenaDifficulty = m.difficulty;
      if (m.practice) maybeShowTutorial(touchMode);
      if (!m.practice) currentTier = m.tier;
      renderTiers();
      $('practiceBanner').hidden = !m.practice;
      if (m.practice && m.difficulty) {
        $('practiceBanner').textContent = t('practiceBannerLevel', {
          level: t(LEVEL_NAME[m.difficulty]),
        });
      }
      renderPracticeLevel();
      practiceBtn.textContent = m.practice ? t('leavePractice') : t('practiceButton');
      break;
    case 'top':
      hud.setTop(m);
      break;
    case 'dm':
      dms?.incoming(m.from);
      break;
    case 'kill':
      hud.kill(m);
      if (m.killer === myName()) {
        sfx.kill();
        renderer.shake(5);
      }
      break;
    case 'spectating':
      if (menu.hidden) setTitle(t('titleWatching'));
      spectateId = m.snakeId;
      $('spectateText').textContent =
        m.snakeId !== 0 ? t('spectating', { name: m.name ?? '' }) : t('spectatingNobody');
      break;
    case 'died': {
      aliveSince = null;
      $('replayBox').hidden = !killReplay.play($<HTMLCanvasElement>('replay'));
      sfx.death();
      renderer.shake(11);
      noteRunEnded();
      // Once per browser: say where the gold went and why cashing out matters.
      {
        const tip = $('deathTip');
        tip.hidden = m.reason === 'disconnect' || localStorage.getItem('deathTipSeen') === '1';
        if (!tip.hidden) localStorage.setItem('deathTipSeen', '1');
      }
      // Sparks where we died: gold (the value spilled) and violet.
      renderer.burst(camX, camY, [THEME.gold, THEME.violet, THEME.gold], 48);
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
      {
        const stat = (k: string, v: string, gold = false): HTMLElement => {
          const d = document.createElement('div');
          const a = document.createElement('b');
          a.textContent = v;
          if (gold) a.className = 'gold';
          const l = document.createElement('span');
          l.textContent = k;
          d.append(a, l);
          return d;
        };
        const mins = Math.floor(m.secondsAlive / 60);
        $('deathStats').replaceChildren(
          stat(t('statAlive'), `${mins}:${String(m.secondsAlive % 60).padStart(2, '0')}`),
          stat(t('statKills'), String(m.kills)),
          stat(t('statPeak'), formatUsd(cents(BigInt(m.peakCents))), true),
        );
      }
      // Practice: the value is shown greyed (it was never real) with a call to play for real.
      $('deathValue').classList.toggle('practice-value', inPractice);
      $('depositCta').hidden = !inPractice;
      death.hidden = false;
      break;
    }
    case 'cashedOut':
    case 'refunded': {
      if (m.t === 'cashedOut') sfx.cashout();
      // A full cashout or a refund ends our snake without a death.
      if (m.t === 'cashedOut' && m.remainingCents !== '0') break;
      selfId = 0;
      aliveSince = null;
      predictor.reset();
      $('deathStats').replaceChildren();
      $('deathValue').classList.remove('practice-value');
      $('deathTip').hidden = true;
      $('replayBox').hidden = true;
      if (m.t === 'cashedOut') noteRunEnded();
      killReplay.stop();
      killReplay.clear();
      if (m.t === 'cashedOut') {
        // Success: a gold burst where the snake was, and the amount counting up.
        renderer.burst(camX, camY, [THEME.gold, THEME.gold, THEME.violet], 64);
        const big = document.createElement('div');
        // Practice amounts are shown muted: they were never real money.
        big.className = inPractice ? 'cashout-amount practice' : 'cashout-amount';
        $('deathStats').append(big);
        countUp(big, BigInt(m.netCents));
      }
      if (m.t === 'cashedOut' && inPractice) {
        $('deathMsg').textContent = t('cashedOutPracticeTitle');
        // The first practice cash-out spells out the fee and that real games are harder.
        const first = localStorage.getItem('practiceCashoutSeen') !== '1';
        localStorage.setItem('practiceCashoutSeen', '1');
        $('deathValue').textContent = first
          ? t('cashedOutPracticeFirst', {
              net: formatUsd(cents(BigInt(m.netCents))),
              rake: formatUsd(cents(BigInt(m.rakeCents))),
            })
          : t('cashedOutPractice', { net: formatUsd(cents(BigInt(m.netCents))) });
        $('depositCta').hidden = false;
      } else if (m.t === 'cashedOut') {
        $('depositCta').hidden = true;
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

/** What the development autopilot sees (only used by ?capture). */
function devView(): import('./dev/autopilot.js').DevView {
  const st = predictor.state;
  return {
    alive: selfId !== 0 && st !== null && st !== undefined,
    x: camX,
    y: camY,
    heading: st?.angle ?? 0,
    mass: st?.mass ?? 0,
    wallRadius: interp.latest?.wallRadius ?? 0,
    pellets: lastPellets,
    orbs: lastOrbs,
    others: interp.latest?.snakes.filter((s) => s.id !== selfId) ?? [],
  };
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

let lastFrame = 0;
/** Set once the account UI exists (it is created after the money check). */
let currentAccount: AccountUi | null = null;
let dms: Dms | null = null;
let lastOwnValue: bigint | null = null;
/** The name this player appears under (account name when signed in). */
function myName(): string {
  return currentAccount?.me?.displayName ?? nameInput.value;
}

function frame(now: number): void {
  const cap = getSettings().fpsCap;
  if (cap > 0 && now - lastFrame < 1000 / cap - 1) {
    requestAnimationFrame(frame);
    return;
  }
  lastFrame = now;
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
  } else if (spectateId !== 0) {
    const watched = remote.find((s) => s.id === spectateId);
    if (watched) {
      camX = watched.points[0] ?? camX;
      camY = watched.points[1] ?? camY;
    }
  }
  const snap = interp.latest;
  const ownView = lastSnap?.snakes.find((x) => x.id === selfId);
  // Gold picked up: the server raised our value.
  const ownValue = selfId !== 0 && ownView ? ownView.valueCents : null;
  if (ownValue !== null && lastOwnValue !== null && ownValue > lastOwnValue) {
    sfx.pickup();
    renderer.floatText(
      camX,
      camY - 48,
      `+${formatUsd(cents(ownValue - lastOwnValue))}`,
      THEME.gold,
    );
  }
  lastOwnValue = ownValue;
  hud.update(
    selfId !== 0 && ownView ? ownView.valueCents : null,
    selfId !== 0 ? aliveSince : null,
    now,
  );
  cashoutUi.update(
    cents(ownView?.valueCents ?? 0n),
    lastSnap?.tick ?? 0,
    selfId !== 0 && ownView !== undefined,
  );
  // Zoom out smoothly as the snake grows, so a big snake still sees around itself.
  const mass = selfId !== 0 ? (predictor.state?.mass ?? 0) : 0;
  const targetZoom = Math.max(0.78, Math.min(1, 1 / (1 + Math.max(0, Math.sqrt(mass) - 8) * 0.02)));
  massZoom += (targetZoom - massZoom) * 0.04;
  const scene: Scene = {
    camX,
    camY,
    zoom: input.zoom * massZoom,
    selfAim: input.angle,
    wallRadius: snap?.wallRadius ?? 0,
    snakes,
    selfId,
    pellets: lastPellets,
    orbs: lastOrbs,
    names,
    now,
  };
  renderer.draw(scene);
  killReplay.record(scene);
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

/** Count an amount up from $0.00 over 0.9 s (display only; integer cents). */
function countUp(node: HTMLElement, target: bigint): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    node.textContent = formatUsd(cents(target));
    return;
  }
  const start = performance.now();
  const step = (now: number): void => {
    const k = Math.min(1, (now - start) / 900);
    const eased = 1 - (1 - k) ** 3;
    node.textContent = formatUsd(cents((target * BigInt(Math.round(eased * 1000))) / 1000n));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function play(): void {
  localStorage.setItem('name', nameInput.value);
  net.control({ t: 'respawn' });
}
playBtn.addEventListener('click', play);
startLobbyArt($<HTMLCanvasElement>('lobbyArt'));
// Connection chip on the play card: live round-trip time to the game server.
const pingChip = $('pingChip');
window.setInterval(() => {
  const ok = net.connected;
  pingChip.classList.toggle('ok', ok);
  pingChip.replaceChildren(
    document.createElement('span'),
    ok ? `${t('connected')} ` : t('connecting'),
  );
  (pingChip.firstChild as HTMLElement).className = 'dot';
  if (ok) {
    const b = document.createElement('b');
    b.textContent = `${Math.round(net.rttMs)} ms`;
    pingChip.append(b);
  }
}, 1000);
$<HTMLButtonElement>('spectate').textContent = t('spectate');
$<HTMLButtonElement>('spectate').addEventListener('click', () => {
  death.hidden = true;
  $('spectateText').textContent = '';
  spectateBar.hidden = false;
  net.control({ t: 'spectate' });
});
$<HTMLButtonElement>('spectateAgain').textContent = t('playAgain');
$<HTMLButtonElement>('toLobby').textContent = t('toLobby');
$<HTMLButtonElement>('toLobby').addEventListener('click', () => {
  setTitle(t('titleLobby'));
  death.hidden = true;
  endSpectate();
  if (inPractice) net.control({ t: 'leavePractice' });
  menu.hidden = false;
});
$<HTMLButtonElement>('spectateAgain').addEventListener('click', play);

// Practice arena (bots only, nothing paid), shown only when the server enables it.
const practiceBtn = $<HTMLButtonElement>('practice');
practiceBtn.textContent = t('practiceButton');
/** Re-checked on every (re)connect, so a server restart cannot leave it stale. */
function refreshFlags(): void {
  void fetch('/api/flags')
    .then((r) =>
      r.ok
        ? (r.json() as Promise<{ practiceArena: boolean; tier10: boolean; tier100: boolean }>)
        : { practiceArena: false, tier10: false, tier100: false },
    )
    .then((f) => {
      practiceBtn.hidden = !f.practiceArena;
      renderPracticeLevel();
      tierFlags = { tier10: f.tier10, tier100: f.tier100 };
      renderTiers();
    })
    .catch(() => {});
}

// Stake tiers ($1 / $10 / $100). Disabled tiers show "soon".
const TIER_BUTTONS = [
  { id: 'usd1', label: '$1', flag: null },
  { id: 'usd10', label: '$10', flag: 'tier10' },
  { id: 'usd100', label: '$100', flag: 'tier100' },
] as const;
let currentTier = 'usd1';
let tierFlags: Record<string, boolean> = {};
function renderTiers(): void {
  const box = $('tiers');
  box.replaceChildren(
    ...TIER_BUTTONS.map((tb) => {
      const open = tb.flag === null || tierFlags[tb.flag] === true;
      const b = document.createElement('button');
      b.textContent = open ? tb.label : `${tb.label} · ${t('tierSoon')}`;
      b.disabled = !open || inPractice;
      b.classList.toggle('selected', tb.id === currentTier);
      b.onclick = () => net.control({ t: 'selectTier', tier: tb.id });
      return b;
    }),
  );
}
refreshFlags();
// Practice difficulty: new players start in Training; the choice is remembered.
type Level = 'training' | 'normal' | 'real';
const LEVELS: [Level, CopyKey, CopyKey][] = [
  ['training', 'levelTraining', 'levelTrainingNote'],
  ['normal', 'levelNormal', 'levelNormalNote'],
  ['real', 'levelReal', 'levelRealNote'],
];
const LEVEL_NAME: Record<Level, CopyKey> = {
  training: 'levelTraining',
  normal: 'levelNormal',
  real: 'levelReal',
};
let practiceLevel: Level = ((): Level => {
  const v = localStorage.getItem('practiceDifficulty');
  return v === 'normal' || v === 'real' ? v : 'training';
})();
function renderPracticeLevel(): void {
  const box = $('practiceLevel');
  box.hidden = practiceBtn.hidden || inPractice;
  const row = document.createElement('div');
  row.className = 'level-row';
  row.setAttribute('role', 'radiogroup');
  row.setAttribute('aria-label', t('practiceLevelLabel'));
  for (const [id, label] of LEVELS) {
    const b = document.createElement('button');
    b.textContent = t(label);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(id === practiceLevel));
    b.classList.toggle('selected', id === practiceLevel);
    b.onclick = () => {
      practiceLevel = id;
      localStorage.setItem('practiceDifficulty', id);
      renderPracticeLevel();
    };
    row.append(b);
  }
  const note = document.createElement('p');
  note.className = 'level-note';
  const chosen = LEVELS.find((l) => l[0] === practiceLevel);
  note.textContent = chosen ? t(chosen[2]) : '';
  box.replaceChildren(row, note);
  if (practiceLevel === 'training' && Number(localStorage.getItem('trainingRuns')) >= 3) {
    const hint = document.createElement('p');
    hint.className = 'level-hint';
    hint.textContent = t('levelUpHint');
    box.append(hint);
  }
}
practiceBtn.addEventListener('click', () => {
  if (inPractice) {
    net.control({ t: 'leavePractice' });
    return;
  }
  net.control({ t: 'practice', difficulty: practiceLevel });
  window.setTimeout(() => net.control({ t: 'respawn' }), 100);
});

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
    currentAccount = account;
    dms = new Dms(
      () => account.me !== null,
      async () => {
        const r = await fetch('/api/friends', { credentials: 'same-origin' });
        if (!r.ok) return [];
        const d = (await r.json()) as { friends: { name: string }[] };
        return d.friends.map((f) => f.name);
      },
    );
    $('depositCta').addEventListener('click', () => account.openDeposit());
    // Reconnect the game socket so the server sees the new identity (the socket auto-reconnects on close).
    account.onIdentityChange = () => {
      quietReconnect = true;
      net.close();
      void account.refresh().then(() => dms?.refresh());
    };
    cashoutUi.onBalanceChange = () => void account.refresh();
    await account.refresh();
    dms.refresh();
    await account.maybeCompleteGoogle();
    await account.handleLinks();
    window.setInterval(() => void account.refresh().then(() => dms?.refresh()), 15_000);
  });

connect();
