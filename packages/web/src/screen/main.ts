// Patch's display page (spec/16 § Screens). Any browser or WebView that opens
// `/app/screen.html#token=<screen token>` becomes a screen: it connects to the
// server's device control socket and draws what it is told, and nothing else.
// The server decides what a screen shows (pages an agent put there, and every
// timer); this page decides how it looks (the four layouts of the approved
// design): the idle clock, one timer filling the screen, a page in a box with
// timers as draggable bubbles over it, and the alarm.

import './screen.css';
import { DeviceControlOutbound } from '@patch/wire/device-control';
import type { DeviceControlInbound } from '@patch/wire/device-control';
import type { GlanceCard, ScreenPage } from '@patch/wire';
import {
  chooseView,
  clockText,
  deviceIdOf,
  formatLeft,
  fractionLeft,
  leftMs,
  pickActive,
  timerColour,
  type ScreenTimer,
} from './model.js';

const TOKEN_KEY = 'patch.screen.token.v1';
const SUBPROTOCOL = 'patch.device';
const CLOSE_UNAUTHORISED = 4401;
const CLOSE_REPLACED = 4409;
const RING_CIRCUMFERENCE = 276.5;

// --- the TV app's bridge ---------------------------------------------------
// On a TV the Patch TV app holds the connection (a foreground service, so it
// stays up while another app is on screen) and this page is only its display:
// the app hands frames to `window.patchFrame` and takes the page's own frames
// (a closed tab, a stopped timer) from `PatchTv.send`.

interface NativeBridge {
  send(frameJson: string): void;
  token(): string;
}
declare global {
  interface Window {
    PatchTv?: NativeBridge;
    patchFrame?: (frameJson: string) => void;
    patchStatus?: (text: string) => void;
  }
}
const native = window.PatchTv;

// --- the token -----------------------------------------------------------

/** The screen's token: from the address it was opened with (then stored), else the stored one. */
function readToken(): string | null {
  const fromAddress = /^#token=(.+)$/.exec(location.hash);
  if (fromAddress) {
    localStorage.setItem(TOKEN_KEY, decodeURIComponent(fromAddress[1]!));
    history.replaceState(null, '', location.pathname + location.search);
  }
  return localStorage.getItem(TOKEN_KEY);
}

// --- state ---------------------------------------------------------------

const state = {
  pages: [] as ScreenPage[],
  focus: null as string | null,
  active: null as string | null,
  timers: [] as ScreenTimer[],
  cards: [] as GlanceCard[],
  /** The server's clock minus this one's, from the last `timers` frame. */
  skewMs: 0,
};

// --- DOM -----------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

const nowEl = el('div', 'now');
const tabsEl = el('div', 'tabs');
const stageEl = el('div', 'stage');
const idleEl = el('div', 'idle');
const idleTime = el('div', 'time');
const idleDay = el('div', 'day');
const idleCards = el('div', 'cards');
idleEl.append(idleTime, idleDay, idleCards);
/** The same cards as a thin strip under a page, when a page is showing. */
const stripEl = el('div', 'cards strip');
const oneEl = el('div', 'wrap');
const oneLabel = el('div', 'label');
const ringEl = el('div', 'ring');
const ringBg = svgCircle('#e8e2d4');
const ringFg = svgCircle('#c46a12');
ringFg.setAttribute('stroke-linecap', 'round');
ringFg.setAttribute('stroke-dasharray', String(RING_CIRCUMFERENCE));
const ringSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
ringSvg.setAttribute('viewBox', '0 0 100 100');
ringSvg.append(ringBg, ringFg);
const ringIn = el('div', 'in');
const oneNum = el('div', 'num');
ringIn.append(oneNum);
ringEl.append(ringSvg, ringIn);
const oneRow = el('div', 'row');
const onePlus = button('big-btn', '+1 min', () => withTimer((t) => update(t, { addSeconds: 60 })));
const onePause = button('big-btn', 'Pause', () =>
  withTimer((t) => update(t, { paused: t.state !== 'paused' })),
);
const oneStop = button('big-btn dark', 'Stop', () => withTimer((t) => stop(t)));
oneRow.append(onePlus, onePause, oneStop);
oneEl.append(oneLabel, ringEl, oneRow);
const boxEl = el('div', 'box');
stageEl.append(idleEl, oneEl, boxEl);
const bubblesEl = el('div');
const alarmEl = el('div', 'alarm');
const alarmWhat = el('div', 'what');
const alarmStop = button('big-btn solid', 'Stop', () => withTimer((t) => stop(t)));
const alarmMore = button('big-btn ghost', '+2 min', () => withTimer((t) => snooze(t, 120)));
const alarmRow = el('div', 'row');
alarmRow.append(alarmStop, alarmMore);
const alarmDone = el('div', 'done');
alarmDone.append(alarmWhat, alarmRow);
alarmEl.append(el('div', 'pulse'), alarmDone);
const dismissFull = button('dismiss-full', '×', () => {
  if (state.active) dismissPage(state.active);
});
const statusEl = el('div', 'status');
document.body.append(nowEl, tabsEl, stageEl, stripEl, bubblesEl, alarmEl, dismissFull, statusEl);

function svgCircle(stroke: string): SVGCircleElement {
  const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  c.setAttribute('cx', '50');
  c.setAttribute('cy', '50');
  c.setAttribute('r', '44');
  c.setAttribute('fill', 'none');
  c.setAttribute('stroke', stroke);
  c.setAttribute('stroke-width', '9');
  return c;
}

// --- messages to the server ------------------------------------------------

let socket: WebSocket | null = null;
let token = '';

function send(frame: DeviceControlInbound): void {
  if (native) {
    native.send(JSON.stringify(frame));
    return;
  }
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    showStatus('Not connected');
    return;
  }
  socket.send(JSON.stringify(frame));
}

let statusTimer: ReturnType<typeof setTimeout> | undefined;
/** A problem the person at the screen can see: a transient line, or (with `hold`) one that stays. */
function showStatus(text: string, hold = false): void {
  statusEl.textContent = text;
  clearTimeout(statusTimer);
  if (!hold && text !== '') statusTimer = setTimeout(() => (statusEl.textContent = ''), 5000);
}

function dismissPage(pageId: string): void {
  send({ type: 'screen_dismissed', pageId });
}

function dismissCard(cardId: string): void {
  send({ type: 'card_dismissed', cardId });
}

async function timersApi(body: Record<string, unknown>): Promise<void> {
  const res = await fetch('/api/timers', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `The server refused it (${res.status})`);
  }
}

function report(p: Promise<void>): void {
  p.catch((e: Error) => showStatus(e.message));
}

function update(t: ScreenTimer, change: Record<string, unknown>): void {
  report(timersApi({ action: 'update', timer: t.id, ...change }));
}

function stop(t: ScreenTimer): void {
  send({ type: 'timer_stopped', timerId: t.id });
}

/** A ringing timer cannot be changed, so "+2 min" stops it and starts a new one with its name. */
function snooze(t: ScreenTimer, seconds: number): void {
  report(
    timersApi({ action: 'cancel', timer: t.id }).then(() =>
      timersApi({ action: 'set', seconds, label: t.label }),
    ),
  );
}

/** Run an action on the timer the screen is showing as its one big thing. */
function withTimer(act: (t: ScreenTimer) => void): void {
  const view = chooseView(state.pages, state.active, state.timers);
  if (view.kind === 'alarm' || view.kind === 'one-timer') act(view.timer);
}

// --- bubbles -------------------------------------------------------------

interface Bubble {
  root: HTMLDivElement;
  name: HTMLSpanElement;
  time: HTMLSpanElement;
}
const bubbles = new Map<string, Bubble>();
const bubblePlace = new Map<string, { left: number; top: number }>();

function makeBubble(t: ScreenTimer, slot: number): Bubble {
  const root = el('div', 'bubble');
  const name = el('span', 'name');
  const time = el('span', 't');
  root.append(
    name,
    time,
    button('x', '×', () => stop(t)),
  );
  root.style.right = '3vmin';
  root.style.bottom = `${3 + slot * 12}vmin`;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;
  // While dragging, a transparent shield covers the screen: a page's iframe
  // would otherwise swallow the pointer as it crosses over it and the drag
  // would stop dead.
  let shield: HTMLDivElement | null = null;
  const move = (e: PointerEvent): void => {
    const left = originX + e.clientX - startX;
    const top = originY + e.clientY - startY;
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
    bubblePlace.set(t.id, { left, top });
  };
  const end = (): void => {
    shield?.remove();
    shield = null;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    root.style.cursor = 'grab';
  };
  root.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = root.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    originX = r.left;
    originY = r.top;
    root.style.right = 'auto';
    root.style.bottom = 'auto';
    root.style.left = `${originX}px`;
    root.style.top = `${originY}px`;
    root.style.cursor = 'grabbing';
    shield = el('div', 'drag-shield');
    document.body.append(shield);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
  const place = bubblePlace.get(t.id);
  if (place) {
    root.style.right = 'auto';
    root.style.bottom = 'auto';
    root.style.left = `${place.left}px`;
    root.style.top = `${place.top}px`;
  }
  return { root, name, time };
}

function syncBubbles(shown: readonly ScreenTimer[], now: number): void {
  const ids = new Set(shown.map((t) => t.id));
  for (const [id, b] of bubbles) {
    if (!ids.has(id)) {
      b.root.remove();
      bubbles.delete(id);
      bubblePlace.delete(id);
    }
  }
  shown.forEach((t, slot) => {
    let b = bubbles.get(t.id);
    if (!b) {
      b = makeBubble(t, slot);
      bubbles.set(t.id, b);
      bubblesEl.append(b.root);
    }
    b.root.style.background = timerColour(state.timers.findIndex((x) => x.id === t.id));
    b.name.textContent = t.label !== '' ? t.label : t.kind === 'alarm' ? 'Alarm' : 'Timer';
    b.time.textContent = formatLeft(leftMs(t, now, state.skewMs));
  });
}

// --- pages ---------------------------------------------------------------

const frames = new Map<string, HTMLIFrameElement>();
let tabsSignature = '';

/** One sandboxed frame per page, kept alive so a page keeps its own state across tab switches. */
function syncPages(active: ScreenPage | null): void {
  const ids = new Set(state.pages.map((p) => p.id));
  for (const [id, f] of frames) {
    if (!ids.has(id)) {
      f.remove();
      frames.delete(id);
    }
  }
  for (const p of state.pages) {
    let f = frames.get(p.id);
    if (!f) {
      f = el('iframe');
      // Scripts run, but the page is its own origin: it cannot reach Patch or this screen's token.
      f.setAttribute('sandbox', 'allow-scripts');
      f.title = p.title;
      boxEl.append(f);
      frames.set(p.id, f);
    }
    if (f.srcdoc !== p.html) f.srcdoc = p.html;
    f.hidden = p !== active;
  }
}

function syncTabs(active: ScreenPage | null): void {
  const signature = JSON.stringify([state.pages.map((p) => [p.id, p.title]), active?.id]);
  if (signature === tabsSignature) return;
  tabsSignature = signature;
  tabsEl.replaceChildren(
    ...state.pages.map((p) => {
      const tab = el('div', p === active ? 'tab on' : 'tab');
      tab.append(el('span', 'dot'), document.createTextNode(p.title));
      tab.append(button('x', '×', () => dismissPage(p.id)));
      tab.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        state.active = p.id;
        render();
      });
      return tab;
    }),
  );
}

/** A card is a button: tap it and it is gone from every screen and app. */
function syncCards(container: HTMLElement): void {
  const signature = JSON.stringify(state.cards);
  if (container.dataset['signature'] === signature) return;
  container.dataset['signature'] = signature;
  container.replaceChildren(
    ...state.cards.map((c) => {
      const card = button('card', '', () => dismissCard(c.id));
      card.append(el('span', 'dot'), el('span', 'text', c.text));
      if (c.detail !== undefined) card.append(el('span', 'detail', c.detail));
      return card;
    }),
  );
}

// --- the alarm sound -------------------------------------------------------

let audio: AudioContext | null = null;
let beeper: ReturnType<typeof setInterval> | undefined;

function beep(): void {
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = 880;
  gain.gain.value = 0.25;
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.25);
}

function setRinging(ringing: boolean): void {
  if (ringing === (beeper !== undefined)) return;
  if (!ringing) {
    clearInterval(beeper);
    beeper = undefined;
    return;
  }
  audio ??= new AudioContext();
  void audio.resume().then(() => {
    // A browser keeps a page silent until someone has touched it; say so rather than ring unheard.
    if (audio?.state !== 'running') showStatus('Touch the screen to hear the alarm', true);
  });
  beeper = setInterval(beep, 1000);
}
document.addEventListener('pointerdown', () => {
  if (audio?.state === 'suspended') {
    void audio.resume();
    showStatus('');
  }
});

// --- drawing -----------------------------------------------------------------

function render(): void {
  const now = Date.now();
  const view = chooseView(state.pages, state.active, state.timers);
  const page = view.kind === 'page' ? view.active : null;
  const full = page?.fullscreen === true;

  nowEl.hidden = view.kind !== 'one-timer';
  tabsEl.hidden = !page || full;
  stageEl.hidden = view.kind === 'alarm';
  stageEl.classList.toggle('full', full);
  idleEl.hidden = view.kind !== 'idle';
  oneEl.hidden = view.kind !== 'one-timer';
  boxEl.hidden = view.kind !== 'page';
  alarmEl.hidden = view.kind !== 'alarm';
  dismissFull.hidden = !full;
  idleCards.hidden = view.kind !== 'idle' || state.cards.length === 0;
  stripEl.hidden = !page || full || state.cards.length === 0;

  const clock = clockText(new Date(now));
  if (view.kind === 'idle') {
    idleTime.textContent = clock.time;
    idleDay.textContent = clock.day;
  }
  if (view.kind === 'one-timer') {
    const t = view.timer;
    nowEl.replaceChildren(
      document.createTextNode(`${clock.time} `),
      Object.assign(el('span'), { textContent: `· ${clock.day}` }),
    );
    oneLabel.textContent = t.label !== '' ? t.label : t.kind === 'alarm' ? 'Alarm' : 'Timer';
    oneNum.textContent = formatLeft(leftMs(t, now, state.skewMs));
    const colour = timerColour(state.timers.findIndex((x) => x.id === t.id));
    ringFg.setAttribute('stroke', colour);
    ringFg.setAttribute(
      'stroke-dashoffset',
      String(RING_CIRCUMFERENCE * (1 - fractionLeft(t, now, state.skewMs))),
    );
    onePause.textContent = t.state === 'paused' ? 'Resume' : 'Pause';
    // An alarm is for a clock time: it can be stopped, not paused or lengthened.
    onePlus.hidden = onePause.hidden = t.kind === 'alarm';
  }
  if (view.kind === 'alarm') {
    const t = view.timer;
    alarmWhat.textContent = t.label !== '' ? t.label : t.kind === 'alarm' ? 'Alarm' : 'Timer';
  }
  setRinging(view.kind === 'alarm');

  syncPages(page);
  syncTabs(page);
  syncCards(idleCards);
  syncCards(stripEl);
  syncBubbles(view.kind === 'page' || view.kind === 'idle' ? view.bubbles : [], now);
}

/** Draw what the server sent: the pages and cards, the timers, or an error to show. */
function applyFrame(frame: DeviceControlOutbound): void {
  switch (frame.type) {
    case 'screen': {
      state.pages = frame.pages;
      state.active = pickActive(frame.pages, frame.focus, state.focus, state.active);
      state.focus = frame.focus;
      state.cards = frame.cards;
      break;
    }
    case 'timers': {
      state.skewMs = frame.serverNow - Date.now();
      state.timers = frame.timers;
      break;
    }
    case 'error':
      showStatus(frame.message);
      break;
    default:
      showStatus(`Unexpected ${frame.type} from the server`);
  }
  render();
}

// --- connection ------------------------------------------------------------

function connect(deviceId: string): void {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/device/control`, [SUBPROTOCOL, token]);
  socket = ws;
  ws.addEventListener('open', () => {
    showStatus('');
    send({ type: 'hello', deviceId, fwVersion: __PATCH_VERSION__, muted: false });
  });
  ws.addEventListener('message', (m: MessageEvent<string>) => {
    applyFrame(DeviceControlOutbound.parse(JSON.parse(m.data)));
  });
  ws.addEventListener('close', (e) => {
    if (e.code === CLOSE_UNAUTHORISED) {
      localStorage.removeItem(TOKEN_KEY);
      setup('This screen is not set up. Add it in Patch settings.');
      return;
    }
    if (e.code === CLOSE_REPLACED) {
      // The same screen opened somewhere else; reconnecting would only take it back and start a fight.
      setup('This screen is open somewhere else.');
      return;
    }
    showStatus('Offline: reconnecting', true);
    setTimeout(() => connect(deviceId), 2000);
  });
}

function setup(message: string): void {
  document.body.replaceChildren(el('div', 'setup', message));
}

const stored = native ? native.token() : readToken();
if (native) {
  token = stored ?? '';
  window.patchFrame = (raw) => applyFrame(DeviceControlOutbound.parse(JSON.parse(raw)));
  window.patchStatus = (text) => showStatus(text, text !== '');
  render();
  setInterval(render, 250);
} else if (stored === null) {
  setup('This screen is not set up. Add it in Patch settings.');
} else {
  token = stored;
  let deviceId: string;
  try {
    deviceId = deviceIdOf(token);
  } catch (e) {
    localStorage.removeItem(TOKEN_KEY);
    setup(`This screen's token is not valid: ${(e as Error).message}`);
    throw e;
  }
  render();
  setInterval(render, 250);
  connect(deviceId);
}
