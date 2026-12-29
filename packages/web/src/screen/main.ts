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
import { callElapsedMs, SCREEN_UNTRUSTED } from '@patch/wire/audio';
import type { GlanceCard, ScreenPage, TimerRequest } from '@patch/wire';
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
import {
  activeCount,
  callTurns,
  chatArtifacts,
  groupForScreen,
  inOrderOf,
  type ScreenChats,
  newestAnswer,
  threadItems,
  type ChatArtifact,
} from './chats.js';
import {
  alarmView,
  artifactView,
  type ArtifactProps,
  type ArtifactView,
  barView,
  button,
  callView,
  chatView,
  chatsView,
  el,
  iconButton,
  idleView,
  pageAskView,
  type PageAskView,
  pageView,
  timerView,
  type BarProps,
  type ChatFoot,
  type ChatProps,
  type ChatView,
  type Line,
  type View,
} from './views.js';
import { startSession } from './session.js';
import { reportCallToApp, reportFootToApp } from './appCall.js';
import { askServerVersion, reloadIfStale } from './liveUpdate.js';
import { pairedToken, tokenInAddress } from './pairing.js';
import { sendDictation, startDictation, type Dictation } from './dictation.js';
import { OneWayCall } from './oneWay.js';
import { footColor, isFrameReady, pageDocument, savedState } from './pageState.js';
import { startRecording } from '../lib/voiceRecorder.js';
import { api } from '../api/rest.js';
import { getActiveWs } from '../api/ws.js';
import {
  formatDuration,
  listedRows,
  asksForLink,
  pageLink,
  MAX_PAGE_ASKS,
  PageAskGate,
  pageAskIn,
  proofNow,
  sendPageAsks,
  requirePreferences,
  useChatStore,
  type ChatRow,
} from '@patch/client';
import { loadCredential } from '../lib/credential.js';
import { webCredentialPlatform } from '../lib/restPlatform.js';
import { serverUrl } from '../lib/serverOrigin.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';
import { titleFor } from '../lib/featureSetup.js';
import { startCall, endVoiceCall, toggleCallMute } from '../lib/voiceController.js';
import { tvBridge } from './tvBridge.js';
import { DEVICE_PROOF_HEADER, type ErrorTitle, errorCopy, verdictOfClose } from '@patch/wire';

const TOKEN_KEY = 'patch.screen.token.v1';
const SUBPROTOCOL = 'patch.device';
const CLOSE_REPLACED = 4409;
const NOT_SET_UP = 'This screen is not set up. Add it in Patch settings.';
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

type Nav =
  | { at: 'home' }
  | { at: 'chats' }
  | { at: 'chat'; chatId: string }
  /** An artifact, over the chat that made it. */
  | { at: 'artifact'; chatId: string; artifactId: string };

const state = {
  pages: [] as ScreenPage[],
  focus: null as string | null,
  active: null as string | null,
  timers: [] as ScreenTimer[],
  cards: [] as GlanceCard[],
  /** The server's clock minus this one's, from the last `timers` frame. */
  skewMs: 0,
  nav: { at: 'home' } as Nav,
  /** The chat last open here: the Chats tab beside a page goes straight back to it. */
  lastChat: null as string | null,
  /** A timer opened from the bar, over whatever is showing. */
  timer: null as string | null,
};

interface DictationState {
  chatId: string;
  status: 'starting' | 'listening' | 'transcribing';
  words: string;
  startedAt: number;
  handle: Dictation | null;
}
let dictating: DictationState | null = null;
/** A one-way call, and the chat it is with. */
let oneWay: { chatId: string; call: OneWayCall } | null = null;

// --- DOM -----------------------------------------------------------------

const mainEl = el('div');
const barEl = el('div', 'bar-host');
/** One sandboxed frame per page lives here for good: moving a frame reloads it. */
const boxEl = el('div', 'pg');
const bubblesEl = el('div');
const dismissFull = iconButton('dismiss-full', 'close', 'Close', () => {
  if (state.active) dismissPage(state.active);
});
const statusEl = el('div', 'status');
document.body.append(mainEl, boxEl, bubblesEl, dismissFull, statusEl);

// --- messages to the server ------------------------------------------------

let socket: WebSocket | null = null;
/** This screen's surface id, from its token; set before anything can be pressed. */
let screenId = '';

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

async function timersApi(body: TimerRequest): Promise<void> {
  if (!native) {
    await api.timerAction(body);
    return;
  }
  const { token, proof } = await native.credential();
  const res = await fetch('/api/timers', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(proof === undefined ? {} : { [DEVICE_PROOF_HEADER]: proof }),
    },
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

function update(t: ScreenTimer, change: Omit<TimerRequest, 'action' | 'timer'>): void {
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
  const wasChat = 'chatId' in state.nav ? state.nav.chatId : null;
  state.nav = nav;
  const next = 'chatId' in nav ? nav.chatId : null;
  if (next !== null) state.lastChat = next;
  state.timer = null;
  if (wasChat !== next) {
    showChat(next);
    if (next !== null) {
      getActiveWs()?.requestHistory(next);
      listArtifacts(next);
    }
  }
  render();
}

function fail(title: ErrorTitle, e: unknown): void {
  useUiStore.getState().pushError(title, { detail: e as Error });
}

/** Beside a page, the Chats tab goes back to the chat last open; from the clock, to the list. */
function openChats(): void {
  const last = state.lastChat;
  if (state.pages.length > 0 && last !== null && useChatStore.getState().chats[last]) {
    go({ at: 'chat', chatId: last });
  } else go({ at: 'chats' });
}

function endOneWay(): void {
  oneWay?.call.end();
  oneWay = null;
  render();
}

/** Whether calls from this screen speak their answers, as its Speak switch was last left. */
const SPEAKS_KEY = 'patch.screen.speaks';
const speaks = (): boolean => localStorage.getItem(SPEAKS_KEY) !== 'no';

/** The Speak switch of a call. Speaking and writing run on different engines, so it moves the call. */
function setSpeaks(chatId: string, on: boolean): void {
  if (!on && !mayListen()) return;
  localStorage.setItem(SPEAKS_KEY, on ? 'yes' : 'no');
  if (on) {
    call(chatId);
    return;
  }
  endVoiceCall({ silent: true });
  if (useVoiceStore.getState().call === null) {
    beginOneWay(chatId);
    return;
  }
  const stopWaiting = useVoiceStore.subscribe((s) => {
    if (s.call !== null) return;
    stopWaiting();
    beginOneWay(chatId);
  });
}

/** The server refuses these words too; this says why before the microphone opens. */
function mayListen(): boolean {
  if (requirePreferences().voiceTrustedDevices.includes(screenId)) return true;
  showStatus(SCREEN_UNTRUSTED);
  return false;
}

function beginOneWay(chatId: string): void {
  if (oneWay || dictating || useVoiceStore.getState().call || !mayListen()) return;
  const call = new OneWayCall({
    record: () => startRecording(),
    dictate: (hooks, rec) => startDictation(chatId, hooks, rec),
    send: (text) => sendDictation(chatId, text, { spoken: true }),
    changed: render,
    ended: (error) => {
      oneWay = null;
      if (error) fail(errorCopy.failed('dictation'), error);
      else showStatus('Stopped listening: nothing was said for 10 minutes', true);
      render();
    },
  });
  oneWay = { chatId, call };
  render();
}

function call(chatId: string): void {
  // One microphone, one listener: a call takes over from a one-way call.
  if (oneWay) endOneWay();
  const here = state.nav.at === 'artifact' && state.nav.chatId === chatId;
  if (!here && useChatStore.getState().chats[chatId]) go({ at: 'chat', chatId });
  void startCall(chatId).catch((e: unknown) => fail(errorCopy.title('callNotStarted'), e));
}

function beginDictation(chatId: string): void {
  if (dictating || oneWay || !mayListen()) return;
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
    iconButton('x', 'close', 'Stop', () => stop(t)),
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
/** The HTML each frame was drawn from; it is drawn again only when that changes. */
const drawnHtml = new WeakMap<HTMLIFrameElement, string>();
/** What each page last saved, ahead of the server when the line is down. */
const pageStates = new Map<string, string>();
/** Pages whose last save has not gone to the server yet. */
const unsaved = new Set<string>();

function sendStates(): void {
  if (!native && socket?.readyState !== WebSocket.OPEN) return;
  for (const pageId of unsaved) {
    send({ type: 'screen_state', pageId, state: pageStates.get(pageId)! });
  }
  unsaved.clear();
}

window.addEventListener('message', (e: MessageEvent<unknown>) => {
  const page = artifact?.frame.contentWindow;
  if (artifact && page && e.source === page) {
    const asked = pageAskIn(e.data, (answer) => page.postMessage(answer, '*'));
    if (asked) artifact.gate.ask(asked);
    if (asksForLink(e.data)) loadArtifact(artifact);
    const color = footColor(e.data);
    if (color !== null) {
      artifact.foot = color;
      render();
    }
    return;
  }
  // Only a page's own frame may save, and only that page's state.
  const from = [...frames].find(([, f]) => f.contentWindow === e.source);
  if (!from) return;
  if (isFrameReady(e.data)) {
    const html = drawnHtml.get(from[1]) ?? '';
    from[1].contentWindow!.postMessage(pageDocument(html, pageStates.get(from[0]) ?? null), '*');
    return;
  }
  try {
    const saved = savedState(e.data);
    if (saved === null) return;
    pageStates.set(from[0], saved);
    unsaved.add(from[0]);
    sendStates();
  } catch (err) {
    showStatus((err as Error).message);
  }
});

/** One sandboxed frame per page, kept alive so a page keeps its own state across tab switches and views. */
function syncPages(active: ScreenPage | null): void {
  const ids = new Set(state.pages.map((p) => p.id));
  for (const [id, f] of frames) {
    if (!ids.has(id)) {
      f.remove();
      frames.delete(id);
      pageStates.delete(id);
      unsaved.delete(id);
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
    f.title = p.title;
    if (drawnHtml.get(f) !== p.html) {
      drawnHtml.set(f, p.html);
      f.src = 'page-frame.html';
    }
    f.hidden = p !== active;
  }
}

// --- an artifact -----------------------------------------------------------

/** The artifact last opened, kept so that going back to it finds it as it was left. */
let artifact: {
  url: string;
  /** When what the frame holds was published: a later one is loaded again. */
  updatedAt: number;
  frame: HTMLIFrameElement;
  foot: string | null;
  /** What the page asks to put to its agent, and Patch's own control over it that sends it. */
  gate: PageAskGate;
  ask: PageAskView;
} | null = null;

function syncArtifact(open: ChatArtifact | null): void {
  if (open && artifact?.url !== open.url) {
    artifact?.frame.remove();
    artifact?.gate.close();
    artifact?.ask.root.remove();
    const frame = createContentFrame();
    // Tells the page it is on a screen, whose bar already shows the time (http/content-shim.ts).
    frame.name = 'patch-screen';
    const { url } = open;
    const ask = pageAskView(
      () => void gate.send(),
      () => gate.discard(),
      () => gate.reachedEnd(),
    );
    const gate = new PageAskGate({
      most: MAX_PAGE_ASKS,
      send: (asks) => sendPageAsks(url, asks),
      changed: (asked) => ask.show(asked),
      failed: (e) => useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e }),
    });
    boxEl.append(frame, ask.root);
    artifact = { url, updatedAt: open.updatedAt, frame, foot: null, gate, ask };
    loadArtifact(artifact);
  } else if (open && artifact && open.updatedAt > artifact.updatedAt) {
    artifact.updatedAt = open.updatedAt;
    loadArtifact(artifact);
  }
  if (!artifact) return;
  reportFootToApp(open && artifact.foot);
  artifact.frame.hidden = open === null;
  artifact.ask.away(open === null);
  if (open) artifact.frame.title = open.title;
}

/** The card's address is bare: the page is loaded by a link it can save its state with. */
function loadArtifact(a: { url: string; frame: HTMLIFrameElement }): void {
  pageLink(a.url).then(
    (link) => {
      a.frame.src = serverUrl(link);
    },
    (e: Error) => useUiStore.getState().pushError(errorCopy.failed('open'), { detail: e }),
  );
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
let bar: { signature: string; view: View } | null = null;

/** Which layout shows, and what it needs; the signature changes only when the picture does. */
interface Choice {
  signature: string;
  build: () => View;
  /** Bring a view already showing up to date; without it, a new signature draws it again. */
  sync?: (view: View) => void;
}

/** The page behind the chats, by name. */
function pageName(): string | null {
  return (state.pages.find((p) => p.id === state.active) ?? state.pages.at(-1))?.title ?? null;
}

function chatFoot(chatId: string): ChatFoot {
  const d = dictating;
  if (d?.chatId === chatId) {
    return {
      kind: 'dictating',
      words: d.words,
      status: d.status,
      elapsedMs: (n) => n - d.startedAt,
      cancel: cancelDictation,
      send: sendDictated,
    };
  }
  const c = useVoiceStore.getState().call;
  if (c?.chatId === chatId) {
    const label = c.reconnecting
      ? 'Reconnecting'
      : c.paused !== null
        ? 'Paused'
        : c.muted
          ? 'Muted'
          : c.phase === 'connecting'
            ? 'Connecting'
            : 'On a call';
    return {
      kind: 'call',
      label,
      speaks: true,
      setSpeaks: (on) => setSpeaks(chatId, on),
      cost: c.cost,
      muted: c.muted,
      words: c.speaker === 'YOU' ? c.transcript : '',
      elapsedMs: (n) =>
        callElapsedMs({
          startedAt: c.startedAt,
          now: n,
          pausedAt: c.pausedAt,
          pausedMs: c.pausedMs,
        }),
      mute: toggleCallMute,
      end: () => endVoiceCall(),
    };
  }
  if (oneWay?.chatId === chatId) {
    const w = oneWay.call;
    return {
      kind: 'call',
      label: w.muted ? 'Muted' : 'On a call',
      speaks: false,
      setSpeaks: (on) => setSpeaks(chatId, on),
      cost: null,
      muted: w.muted,
      words: w.words,
      elapsedMs: (n) => n - w.startedAt,
      mute: () => w.setMuted(!w.muted),
      end: endOneWay,
    };
  }
  return {
    kind: 'idle',
    call: () => (speaks() ? call(chatId) : beginOneWay(chatId)),
    dictate: () => beginDictation(chatId),
  };
}

/** Each opened chat's artifacts as the server lists them: the thread only knows those in the part it has loaded. */
const listed = new Map<string, ChatArtifact[]>();

function listArtifacts(chatId: string): void {
  api.getChatArtifacts(chatId).then(
    ({ artifacts }) => {
      // The server lists Pads too, and those open only in the app.
      listed.set(chatId, artifacts.filter((x) => x.ref?.kind === 'artifact').reverse());
      render();
    },
    (e: unknown) => fail(errorCopy.failed('load'), e),
  );
}

/** The one published last is at the end. */
function artifactsOf(chatId: string): ChatArtifact[] {
  const loaded = chatArtifacts(useChatStore.getState().timelines[chatId] ?? []);
  const known = new Set(loaded.map((a) => a.artifactId));
  return [...(listed.get(chatId) ?? []).filter((a) => !known.has(a.artifactId)), ...loaded];
}

function artifactProps(chatId: string): ArtifactProps {
  const foot = chatFoot(chatId);
  const heard: Line[] =
    foot.kind !== 'idle' && foot.words !== ''
      ? [{ key: 'heard', you: true, text: foot.words }]
      : [];
  const items = threadItems(useChatStore.getState().timelines[chatId] ?? []);
  return {
    back: () => go({ at: 'chat', chatId }),
    foot,
    said: foot.kind === 'dictating' ? heard : [...newestAnswer(items), ...heard],
    clock: (n) => clockText(new Date(n)).time,
  };
}

function chatProps(chatId: string, row: ChatRow): ChatProps {
  const openArtifact = (artifactId: string): void => go({ at: 'artifact', chatId, artifactId });
  const made = artifactsOf(chatId).at(-1);
  return {
    row,
    items: threadItems(useChatStore.getState().timelines[chatId] ?? []),
    status: row.chatStatus?.message ?? null,
    foot: chatFoot(chatId),
    page: made?.title ?? pageName(),
    back: () => go({ at: 'chats' }),
    toPage: () => (made ? openArtifact(made.artifactId) : go({ at: 'home' })),
    openArtifact,
    earlier: () => getActiveWs()?.loadEarlier(chatId),
  };
}

function timerChoice(t: ScreenTimer, count: number, back?: () => void): Choice {
  return {
    signature: JSON.stringify(['timer', t, count, back !== undefined]),
    build: () =>
      timerView({
        timer: t,
        skewMs: state.skewMs,
        interactive,
        count,
        plus: () => update(t, { addSeconds: 60 }),
        pause: () => update(t, { paused: t.state !== 'paused' }),
        cancel: () => stop(t),
        openChats,
        ...(back ? { back } : {}),
      }),
  };
}

/** The chat being talked to, by a call or a one-way call. */
function talkingTo(): string | null {
  return useVoiceStore.getState().call?.chatId ?? oneWay?.chatId ?? null;
}

/** The timers, soonest first, and the call under way on a chat that is not showing. */
function barProps(): BarProps {
  const talking = talkingTo();
  const here = 'chatId' in state.nav ? state.nav.chatId : null;
  const away = talking !== null && talking !== here ? talking : null;
  return {
    timers: [...state.timers].sort((a, b) => a.endsAt - b.endsAt),
    skewMs: state.skewMs,
    call: away === null ? null : 'On a call',
    open: (id) => {
      state.timer = id;
      render();
    },
    toCall: () => {
      if (away !== null) go({ at: 'chat', chatId: away });
    },
  };
}

/** The chat list as last drawn, while it is open. */
let chatsShown: ScreenChats | null = null;

function choose(now: number): Choice {
  const timers = chooseView(state.pages, state.active, state.timers);
  const clock = (n: number) => clockText(new Date(n));
  const chatRows = listedRows(useChatStore.getState().chats);
  const fresh = groupForScreen(chatRows);
  const chats = chatsShown ? inOrderOf(chatsShown, fresh) : fresh;
  chatsShown = interactive && state.nav.at === 'chats' ? chats : null;
  const count = activeCount(chats);
  const voice = useVoiceStore.getState();
  const theme = document.documentElement.dataset['theme'];
  const callPatch = talkingTo() === null ? () => call(MANAGER_CHAT) : null;

  if (timers.kind === 'alarm') {
    const t = timers.timer;
    return {
      signature: `alarm:${t.id}:${t.label}:${theme}`,
      build: () =>
        alarmView({
          timer: t,
          stop: () => stop(t),
          snooze: () => snooze(t),
          snoozeFor: `${SNOOZE_SECONDS / 60} min`,
        }),
    };
  }

  const opened = state.timers.find((t) => t.id === state.timer);
  if (opened) return timerChoice(opened, count, () => ((state.timer = null), render()));

  // A call is shown in its own chat; this is a call with nothing else on the screen.
  if (interactive && voice.call && state.nav.at === 'home' && state.pages.length === 0) {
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
      signature: JSON.stringify([
        'chats',
        chats,
        Math.floor(now / 60_000),
        theme,
        callPatch === null,
      ]),
      build: () =>
        chatsView({
          chats,
          now,
          home: () => go({ at: 'home' }),
          homeName: pageName() ?? 'Clock',
          callPatch,
          open: (chatId) => go({ at: 'chat', chatId }),
        }),
    };
  }

  if (interactive && state.nav.at === 'artifact') {
    const { chatId, artifactId } = state.nav;
    const made = artifactsOf(chatId).find((a) => a.artifactId === artifactId);
    if (made) {
      return {
        signature: JSON.stringify(['artifact', artifactId, made.title]),
        build: () => artifactView(artifactProps(chatId)),
        sync: (view) => (view as ArtifactView).sync(artifactProps(chatId)),
      };
    }
    state.nav = { at: 'chat', chatId };
  }

  if (interactive && state.nav.at === 'chat') {
    const chatId = state.nav.chatId;
    const row = useChatStore.getState().chats[chatId];
    if (row === undefined) {
      state.nav = { at: 'chats' };
      return choose(now);
    }
    return {
      signature: JSON.stringify(['chat', chatId]),
      build: () => chatView(chatProps(chatId, row)),
      sync: (view) => (view as ChatView).sync(chatProps(chatId, row)),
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
          openChats,
        }),
    };
  }

  if (timers.kind === 'one-timer') return timerChoice(timers.timer, count);

  const onClock = barProps();
  return {
    signature: JSON.stringify([
      'idle',
      state.cards,
      count,
      theme,
      onClock.timers,
      onClock.call,
      state.skewMs,
    ]),
    build: () =>
      idleView({
        cards: state.cards,
        interactive,
        count,
        bar: onClock,
        clock,
        dismissCard,
        callPatch: () => call(MANAGER_CHAT),
        openChats,
      }),
  };
}

/** The bar, or nothing when there is nothing for it to hold. */
function syncBar(on: boolean, now: number): void {
  const p = barProps();
  const has = on && (p.timers.length > 0 || p.call !== null);
  document.body.classList.toggle('barred', has);
  const signature = JSON.stringify([has, p.timers, p.call]);
  if (bar?.signature !== signature) {
    const view = barView(p);
    barEl.replaceChildren(...(has ? [view.root] : []));
    bar = { signature, view };
  }
  bar.view.tick?.(now);
}

/** Whether a finger is on the screen: the chat list is not drawn again under it, or a tap would be lost. */
let touching = false;
for (const [type, down] of [
  ['touchstart', true],
  ['touchend', false],
  ['touchcancel', false],
] as const) {
  // After the tap's own click, which comes behind touchend.
  addEventListener(type, () => (down ? (touching = true) : setTimeout(lifted, 50)), {
    passive: true,
  });
}
function lifted(): void {
  touching = false;
  render();
}

function render(): void {
  const now = Date.now();
  applyTheme(new Date(now), location.search);
  const timers = chooseView(state.pages, state.active, state.timers);
  const page = timers.kind === 'page' ? timers.active : null;

  const next = choose(now);
  const chatsAgain = [shown, next].every((v) => v?.signature.startsWith('["chats"'));
  if (shown && chatsAgain && touching) next.signature = shown.signature;
  if (!shown || shown.signature !== next.signature) {
    const view = next.build();
    // The chat list is drawn again whenever any chat changes: it stays where the user scrolled it.
    const at = mainEl.querySelector('.lst2')?.scrollTop ?? 0;
    mainEl.replaceChildren(view.root);
    const list = mainEl.querySelector('.lst2');
    if (list) list.scrollTop = at;
    shown = { signature: next.signature, view };
  } else next.sync?.(shown.view);
  shown.view.tick?.(now);

  const onPage = shown.signature.startsWith('["page"');
  const nav = state.nav;
  const made =
    nav.at === 'artifact' && shown.signature.startsWith('["artifact"')
      ? artifactsOf(nav.chatId).find((a) => a.artifactId === nav.artifactId)!
      : null;
  syncArtifact(made);
  boxEl.hidden = !onPage && made === null;
  boxEl.className = onPage && page?.fullscreen ? 'pg full' : 'pg';
  boxEl.classList.toggle('carded', onPage && state.cards.length > 0);
  boxEl.classList.toggle('made', made !== null);
  dismissFull.hidden = !(onPage && page?.fullscreen);
  syncPages(onPage ? page : null);
  // Timers sit in the bar over everything but the clock (which draws them itself), the alarm,
  // one timer filling the screen, and a full-screen page, which has nothing over it but bubbles.
  const full = onPage && page?.fullscreen === true;
  const barred = !full && !/^(\["(idle|timer)"|alarm:)/.test(shown.signature);
  // The bar is part of the view's own top row, which a view redraws when it changes.
  if (barred) {
    const slot = shown.view.root.querySelector('.bar-slot')!;
    if (barEl.parentElement !== slot) slot.append(barEl);
  }
  syncBar(barred, now);
  syncBubbles(full && 'bubbles' in timers ? timers.bubbles : [], now);
  const ringing = timers.kind === 'alarm';
  setRinging(ringing);
  reloadIfStale(ringing || dictating !== null || oneWay !== null);
}

/** Draw what the server sent: the pages and cards, the timers, or an error to show. */
function applyFrame(frame: DeviceControlOutbound): void {
  switch (frame.type) {
    case 'screen': {
      for (const [id, saved] of Object.entries(frame.states ?? {})) {
        if (!pageStates.has(id)) pageStates.set(id, saved);
      }
      // A page brought to the front while a chat is open is what was just asked for.
      if (frame.focus !== null && frame.focus !== state.focus && state.nav.at !== 'home') {
        if (!dictating) go({ at: 'home' });
      }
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

async function connect(deviceId: string): Promise<void> {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Read each time: the account layer replaces the token as it binds and renews it.
  const token = loadCredential();
  if (token === null) return setup(NOT_SET_UP);
  const proof = await proofNow(token);
  const shown = [SUBPROTOCOL, token, ...(proof === null ? [] : [proof])];
  const ws = new WebSocket(`${proto}//${location.host}/device/control`, shown);
  socket = ws;
  /** What the server said was wrong, before it closed. */
  let said = '';
  ws.addEventListener('open', () => {
    showStatus('');
    send({ type: 'hello', deviceId, fwVersion: __PATCH_VERSION__, muted: false });
    sendStates();
  });
  ws.addEventListener('message', (m: MessageEvent<string>) => {
    const frame = DeviceControlOutbound.parse(JSON.parse(m.data));
    if (frame.type === 'error') said = frame.message;
    applyFrame(frame);
  });
  ws.addEventListener('close', (e) => {
    // Only a refusal drops the token (spec/10 § Renewal). One that ran out is
    // renewed, and `auth error` is dialled again like a dropped link.
    const verdict = verdictOfClose(e.code, e.reason)?.kind;
    const notSetUp = (): void => {
      localStorage.removeItem(TOKEN_KEY);
      setup(NOT_SET_UP);
    };
    if (verdict === 'refused') return notSetUp();
    if (e.code === CLOSE_REPLACED) {
      // The same screen opened somewhere else; reconnecting would only take it back and start a fight.
      setup('This screen is open somewhere else.');
      return;
    }
    showStatus((verdict === 'retry' && said) || 'Offline: reconnecting', true);
    const again = (): void => void setTimeout(() => void connect(deviceId), 2000);
    if (verdict !== 'expired') return again();
    void webCredentialPlatform.renew().then((r) => (r.kind === 'refused' ? notSetUp() : again()));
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
  window.patchFrame = (raw) => applyFrame(DeviceControlOutbound.parse(JSON.parse(raw)));
  window.patchStatus = (text) => {
    showStatus(text, text !== '');
    // No problem to show: the app is connected, for the first time or again after a release.
    if (text === '') report(askServerVersion());
  };
  render();
  setInterval(render, 250);
} else {
  void readToken().then(start);
}

function start(stored: string | null): void {
  if (stored === null) {
    setup(NOT_SET_UP);
    return;
  }
  let deviceId: string;
  try {
    deviceId = deviceIdOf(stored);
    screenId = deviceId;
  } catch (e) {
    localStorage.removeItem(TOKEN_KEY);
    setup(`This screen's token is not valid: ${(e as Error).message}`);
    throw e;
  }
  startSession(TOKEN_KEY);
  redrawOnStores();
  // Inside the Patch app, the app shows this page's call in its notification.
  reportCallToApp();
  render();
  setInterval(render, 250);
  void connect(deviceId);
}
