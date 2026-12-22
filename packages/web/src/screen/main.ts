// Patch's display page (spec/16 § Screens). Any browser or WebView that opens
// `/app/screen.html#token=<screen token>` becomes a screen once the person at it
// confirms (pairing.ts). The control socket
// tells it what Patch puts on it (pages, glance cards, timers). On a device with
// a microphone and its own connection (a tablet, a browser) the same token also
// runs Patch's account layer, so the screen lists chats, calls the Manager or a
// chat, and dictates into one. The layouts are the approved tablet design
// (views.ts); this module decides which one shows and what its buttons do.

import { createContentFrame } from '../lib/contentFrame.js';
import './screen.css';
import { emptyLayout } from '../model/workspace.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { DeviceControlOutbound } from '@patch/wire/device-control';
import type { DeviceControlInbound } from '@patch/wire/device-control';
import { callElapsedMs } from '@patch/wire/audio';
import type { GlanceCard, ScreenPage } from '@patch/wire';
import {
  SNOOZE_SECONDS,
  chooseView,
  clockText,
  deviceIdOf,
  leftMs,
  pickActive,
  timerName,
  type ScreenTimer,
} from './model.js';
import { applyTheme } from './theme.js';
import { NOTIFICATION_SOUNDS, TIMER_RING_S } from '../lib/notificationSoundSynth.js';
import { activeCount, callTurns, groupForScreen, threadItems } from './chats.js';
import {
  alarmView,
  button,
  callView,
  chatView,
  chatsView,
  el,
  idleView,
  pageView,
  timerView,
  type DictationProps,
  type View,
} from './views.js';
import { startSession } from './session.js';
import { reportCallToApp } from './appCall.js';
import { reloadWhenStale } from './liveUpdate.js';
import { pairedToken, tokenInAddress } from './pairing.js';
import { sendDictation, startDictation, type Dictation } from './dictation.js';
import { getActiveWs } from '../api/ws.js';
import { formatDuration, listedRows, useChatStore } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';
import { titleFor } from '../lib/featureSetup.js';
import { startCall, endVoiceCall, toggleCallMute } from '../lib/voiceController.js';
import { tvBridge } from './tvBridge.js';
import { type ErrorTitle, errorCopy, verdictOfClose } from '@patch/wire';

const TOKEN_KEY = 'patch.screen.token.v1';
const SUBPROTOCOL = 'patch.device';
const CLOSE_REPLACED = 4409;
/** The Manager's thread: what "Call Patch" rings. */
const MANAGER_CHAT = 'thread_manager';

// --- the TV app's bridge ---------------------------------------------------
// On a TV the Patch TV app holds the connection (a foreground service, so it
// stays up while another app is on screen) and this page is only its display:
// the app hands frames to `window.patchFrame` and takes the page's own frames
// (a closed tab, a stopped timer) over its bridge. A TV has no microphone
// here and opens no socket, so it offers no calls or chats.

declare global {
  interface Window {
    patchFrame?: (frameJson: string) => void;
    patchStatus?: (text: string) => void;
  }
}
const native = tvBridge();
const interactive = native === undefined;

// --- the token -----------------------------------------------------------

/** Ask whether to set this screen up with the token its address carries. */
function confirmPairing(replacing: boolean): Promise<boolean> {
  applyTheme(new Date(), location.search);
  return new Promise((resolve) => {
    const panel = el('div', 'setup pair');
    const answer = (yes: boolean): void => {
      panel.remove();
      resolve(yes);
    };
    const actions = el('div', 'pair-acts');
    actions.append(
      button('btn quiet', 'Cancel', () => answer(false)),
      button('btn pri', replacing ? 'Replace' : 'Set up', () => answer(true)),
    );
    const title = replacing ? 'Replace the screen set up here?' : 'Set up this screen?';
    panel.append(el('div', undefined, title), actions);
    document.body.append(panel);
  });
}

/** The screen's token: the stored one, or the address's once the person has confirmed it. */
async function readToken(): Promise<string | null> {
  const offered = tokenInAddress(location.hash);
  if (offered !== null) {
    history.replaceState(null, '', location.pathname + location.search);
    try {
      deviceIdOf(offered);
    } catch (e) {
      showStatus(`The link's token is not valid: ${(e as Error).message}`, true);
      return localStorage.getItem(TOKEN_KEY);
    }
  }
  return pairedToken({
    offered,
    stored: localStorage.getItem(TOKEN_KEY),
    confirm: confirmPairing,
    keep: (t) => localStorage.setItem(TOKEN_KEY, t),
  });
}

// --- state ---------------------------------------------------------------

type Nav = { at: 'home' } | { at: 'chats' } | { at: 'chat'; chatId: string };

const state = {
  pages: [] as ScreenPage[],
  focus: null as string | null,
  active: null as string | null,
  timers: [] as ScreenTimer[],
  cards: [] as GlanceCard[],
  /** The server's clock minus this one's, from the last `timers` frame. */
  skewMs: 0,
  nav: { at: 'home' } as Nav,
};

interface DictationState {
  chatId: string;
  status: 'starting' | 'listening' | 'transcribing';
  words: string;
  startedAt: number;
  handle: Dictation | null;
}
let dictating: DictationState | null = null;

// --- DOM -----------------------------------------------------------------

const mainEl = el('div');
/** One sandboxed frame per page lives here for good: moving a frame reloads it. */
const boxEl = el('div', 'pg');
const bubblesEl = el('div');
const dismissFull = button('dismiss-full', '×', () => {
  if (state.active) dismissPage(state.active);
});
const statusEl = el('div', 'status');
document.body.append(mainEl, boxEl, bubblesEl, dismissFull, statusEl);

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

/** A ringing timer cannot be changed, so snoozing stops it and starts a new one with its name. */
function snooze(t: ScreenTimer): void {
  report(
    timersApi({ action: 'cancel', timer: t.id }).then(() =>
      timersApi({ action: 'set', seconds: SNOOZE_SECONDS, label: t.label }),
    ),
  );
}

// --- navigation, calls and dictation ---------------------------------------

/** The screen has no tab row: its layout is the one chat it shows, or nothing. */
function showChat(chatId: string | null): void {
  const layout = useLayoutStore.getState();
  if (chatId === null) layout.load(emptyLayout());
  else layout.place({ kind: 'chat', chatId }, 'open');
}

function go(nav: Nav): void {
  const wasChat = state.nav.at === 'chat' ? state.nav.chatId : null;
  state.nav = nav;
  const next = nav.at === 'chat' ? nav.chatId : null;
  if (wasChat !== next) {
    showChat(next);
    if (next !== null) getActiveWs()?.requestHistory(next);
  }
  render();
}

function fail(title: ErrorTitle, e: unknown): void {
  useUiStore.getState().pushError(title, { detail: e as Error });
}

function call(chatId: string): void {
  void startCall(chatId).catch((e: unknown) => fail(errorCopy.title('callNotStarted'), e));
}

function beginDictation(chatId: string): void {
  if (dictating) return;
  const d: DictationState = {
    chatId,
    status: 'starting',
    words: '',
    startedAt: Date.now(),
    handle: null,
  };
  dictating = d;
  render();
  startDictation(chatId, {
    onPartial: (words) => {
      if (dictating !== d) return;
      d.words = words;
      render();
    },
    onError: (m) => fail(errorCopy.failed('dictation'), new Error(m)),
  }).then(
    (handle) => {
      if (dictating !== d) {
        handle.cancel();
        return;
      }
      d.handle = handle;
      d.status = 'listening';
      d.startedAt = Date.now();
      render();
    },
    (e: unknown) => {
      if (dictating === d) dictating = null;
      fail(errorCopy.failed('dictation'), e);
      render();
    },
  );
}

function cancelDictation(): void {
  const d = dictating;
  dictating = null;
  d?.handle?.cancel();
  render();
}

function sendDictated(): void {
  const d = dictating;
  if (!d?.handle || d.status !== 'listening') return;
  d.status = 'transcribing';
  render();
  d.handle.finish().then(
    (text) => {
      if (dictating !== d) return;
      dictating = null;
      try {
        sendDictation(d.chatId, text);
      } catch (e) {
        fail(errorCopy.failed('dictation'), e);
      }
      render();
    },
    (e: unknown) => {
      if (dictating !== d) return;
      dictating = null;
      fail(errorCopy.failed('dictation'), e);
      render();
    },
  );
}

// --- bubbles -------------------------------------------------------------

interface BubbleEls {
  root: HTMLDivElement;
  name: HTMLSpanElement;
  time: HTMLSpanElement;
}
const bubbles = new Map<string, BubbleEls>();
const bubblePlace = new Map<string, { left: number; top: number }>();

function makeBubble(t: ScreenTimer, slot: number): BubbleEls {
  const root = el('div', 'bub');
  const name = el('span', 'n');
  const time = el('span', 'tm num');
  root.append(
    name,
    time,
    button('x', '×', () => stop(t)),
  );
  root.style.right = '4.4vmin';
  root.style.bottom = `${6 + slot * 12}vmin`;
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
    b.name.textContent = timerName(t);
    b.time.textContent = formatDuration(leftMs(t, now, state.skewMs), 'clock');
  });
}

// --- pages ---------------------------------------------------------------

const frames = new Map<string, HTMLIFrameElement>();

/** One sandboxed frame per page, kept alive so a page keeps its own state across tab switches and views. */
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
      // Scripts run, but the page is its own origin: it cannot reach Patch or this screen's token.
      f = createContentFrame();
      f.title = p.title;
      boxEl.append(f);
      frames.set(p.id, f);
    }
    if (f.srcdoc !== p.html) f.srcdoc = p.html;
    f.hidden = p !== active;
  }
}

// --- the alarm sound -------------------------------------------------------

let audio: AudioContext | null = null;
let beeper: ReturnType<typeof setInterval> | undefined;

// The timer notification sound (spec/09 § Notification sounds), rung again and again.
function ring(): void {
  if (!audio) return;
  NOTIFICATION_SOUNDS.timer(audio, audio.currentTime + 0.02);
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
    else ring();
  });
  beeper = setInterval(ring, TIMER_RING_S * 1000);
}
document.addEventListener('pointerdown', () => {
  if (audio?.state === 'suspended') {
    void audio.resume();
    showStatus('');
  }
});

// --- drawing -----------------------------------------------------------------

let shown: { signature: string; view: View } | null = null;

/** Which layout shows, and what it needs; the signature changes only when the picture does. */
function choose(now: number): { signature: string; build: () => View } {
  const timers = chooseView(state.pages, state.active, state.timers);
  const clock = (n: number) => clockText(new Date(n));
  const chatRows = listedRows(useChatStore.getState().chats);
  const chats = groupForScreen(chatRows);
  const count = activeCount(chats);
  const voice = useVoiceStore.getState();
  const theme = document.documentElement.dataset['theme'];

  if (timers.kind === 'alarm') {
    const t = timers.timer;
    return {
      signature: `alarm:${t.id}:${t.label}:${theme}`,
      build: () =>
        alarmView({
          timer: t,
          stop: () => stop(t),
          snooze: () => snooze(t),
          snoozeLabel: `Snooze ${SNOOZE_SECONDS / 60} min`,
        }),
    };
  }

  if (interactive && voice.call) {
    const c = voice.call;
    const entries = useChatStore.getState().timelines[c.chatId] ?? [];
    const row = useChatStore.getState().chats[c.chatId];
    const turns = callTurns(
      entries,
      c.speaker === 'YOU' ? c.transcript : '',
      c.lastLine,
      c.speaker,
    );
    const note = c.reconnecting ? 'Reconnecting…' : c.paused !== null ? 'Paused' : '';
    const name = c.chatId === MANAGER_CHAT ? 'Manager' : (row?.name ?? row?.preview ?? 'Chat');
    return {
      signature: JSON.stringify(['call', c.chatId, note, c.cost, c.muted, turns, name, theme]),
      build: () =>
        callView({
          name: `Patch · ${name}`,
          note,
          cost: c.cost,
          elapsedMs: (n) =>
            callElapsedMs({
              startedAt: c.startedAt,
              now: n,
              pausedAt: c.pausedAt,
              pausedMs: c.pausedMs,
            }),
          turns,
          muted: c.muted,
          mute: toggleCallMute,
          end: () => endVoiceCall(),
        }),
    };
  }

  if (interactive && state.nav.at === 'chats') {
    return {
      signature: JSON.stringify(['chats', chats, Math.floor(now / 60_000), theme]),
      build: () =>
        chatsView({
          chats,
          now,
          home: () => go({ at: 'home' }),
          callPatch: () => call(MANAGER_CHAT),
          open: (chatId) => go({ at: 'chat', chatId }),
        }),
    };
  }

  if (interactive && state.nav.at === 'chat') {
    const chatId = state.nav.chatId;
    const row = useChatStore.getState().chats[chatId];
    if (row === undefined) {
      state.nav = { at: 'chats' };
      return choose(now);
    }
    const items = threadItems(useChatStore.getState().timelines[chatId] ?? []);
    const d = dictating?.chatId === chatId ? dictating : null;
    const dictation: DictationProps | null = d && {
      words: d.words,
      status: d.status,
      elapsedMs: (n) => n - d.startedAt,
      cancel: cancelDictation,
      send: sendDictated,
    };
    return {
      signature: JSON.stringify(['chat', row, items, d && [d.status, d.words], theme]),
      build: () =>
        chatView({
          row,
          items,
          status: row.chatStatus?.message ?? null,
          dictation,
          back: () => go({ at: 'chats' }),
          call: () => call(chatId),
          dictate: () => beginDictation(chatId),
        }),
    };
  }

  if (timers.kind === 'page') {
    const full = timers.active.fullscreen;
    return {
      signature: JSON.stringify([
        'page',
        timers.pages.map((p) => [p.id, p.title]),
        timers.active.id,
        full,
        state.cards,
        count,
        theme,
      ]),
      build: () =>
        pageView({
          tabs: timers.pages.map((p) => ({ id: p.id, title: p.title, on: p === timers.active })),
          cards: state.cards,
          fullscreen: full,
          interactive,
          count,
          select: (id) => {
            state.active = id;
            render();
          },
          dismissPage,
          dismissCard,
          callPatch: () => call(MANAGER_CHAT),
          openChats: () => go({ at: 'chats' }),
        }),
    };
  }

  if (timers.kind === 'one-timer') {
    const t = timers.timer;
    return {
      signature: JSON.stringify(['timer', t, count, theme]),
      build: () =>
        timerView({
          timer: t,
          skewMs: state.skewMs,
          interactive,
          count,
          plus: () => update(t, { addSeconds: 60 }),
          pause: () => update(t, { paused: t.state !== 'paused' }),
          cancel: () => stop(t),
          openChats: () => go({ at: 'chats' }),
        }),
    };
  }

  return {
    signature: JSON.stringify(['idle', state.cards, count, theme]),
    build: () =>
      idleView({
        cards: state.cards,
        interactive,
        count,
        clock,
        dismissCard,
        callPatch: () => call(MANAGER_CHAT),
        openChats: () => go({ at: 'chats' }),
      }),
  };
}

function render(): void {
  const now = Date.now();
  applyTheme(new Date(now), location.search);
  const timers = chooseView(state.pages, state.active, state.timers);
  const page = timers.kind === 'page' ? timers.active : null;

  const next = choose(now);
  if (!shown || shown.signature !== next.signature) {
    const view = next.build();
    mainEl.replaceChildren(view.root);
    shown = { signature: next.signature, view };
  }
  shown.view.tick?.(now);

  const onPage = shown.signature.startsWith('["page"');
  boxEl.hidden = !onPage;
  boxEl.className = onPage && page?.fullscreen ? 'pg full' : 'pg';
  dismissFull.hidden = !(onPage && page?.fullscreen);
  syncPages(page);
  const onBubbles = onPage || shown.signature.startsWith('["idle"');
  syncBubbles(onBubbles && 'bubbles' in timers ? timers.bubbles : [], now);
  setRinging(timers.kind === 'alarm');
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
    // Only a refusal drops the token (spec/10 § Renewal). A server that failed
    // while checking it (`auth error`) is dialled again like a dropped link; a
    // screen's token never expires, so there is nothing to renew.
    if (verdictOfClose(e.code, e.reason)?.kind === 'refused') {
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

/** Redraw when the account layer changes (chats, a call), at most once a frame. */
function redrawOnStores(): void {
  let queued = false;
  const again = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      render();
    });
  };
  useChatStore.subscribe(again);
  useVoiceStore.subscribe(again);
  // The app opens a first-use setup window when a call or dictation lacks a key or an engine. A
  // screen has nowhere to do that setup, so it says what is missing, in the same words.
  useFeatureSetupStore.subscribe((s) => {
    if (!s.request) return;
    showStatus(s.request.gap?.message ?? `${titleFor(s.request)} in the Patch app.`);
    s.close();
  });
  // The account layer's errors (a refused call, no microphone) are said on the screen, never dropped.
  useUiStore.subscribe((s, prev) => {
    if (s.errors === prev.errors) return;
    const last = s.errors[s.errors.length - 1];
    if (last) showStatus(last.detail ? `${last.message}: ${last.detail}` : last.message);
  });
}

if (native) {
  void native.token().then((t) => (token = t));
  window.patchFrame = (raw) => applyFrame(DeviceControlOutbound.parse(JSON.parse(raw)));
  window.patchStatus = (text) => showStatus(text, text !== '');
  render();
  setInterval(render, 250);
} else {
  void readToken().then(start);
}

function start(stored: string | null): void {
  if (stored === null) {
    setup('This screen is not set up. Add it in Patch settings.');
    return;
  }
  token = stored;
  let deviceId: string;
  try {
    deviceId = deviceIdOf(token);
  } catch (e) {
    localStorage.removeItem(TOKEN_KEY);
    setup(`This screen's token is not valid: ${(e as Error).message}`);
    throw e;
  }
  startSession(TOKEN_KEY);
  redrawOnStores();
  // Inside the Patch app, the app shows this page's call in its notification.
  reportCallToApp();
  reloadWhenStale();
  render();
  setInterval(render, 250);
  connect(deviceId);
}
