// The display page's layouts (the approved tablet design, spec/16 § Screens):
// idle, a call, the chat list, one chat (and dictating into it), a page, a timer
// and the alarm. Each builder returns its DOM and, where it shows a changing
// number, a `tick` that updates it in place. No state lives here: the page hands
// each view what to show and what its buttons do.

import { watchEndShown } from '../lib/endShown.js';
import { swipeAway } from './swipeAway.js';
import type { GlanceCard } from '@patch/wire';
import { formatCallCost, type LiveCallCost } from '@patch/wire/audio';
import { formatTotal, fractionLeft, leftMs, timerName, type ScreenTimer } from './model.js';
import {
  chatTitle,
  stateLabel,
  stateOf,
  type CallTurn,
  type ScreenChats,
  type ThreadItem,
} from './chats.js';
import {
  ASK_WHY,
  formatDuration,
  relativeTime,
  sendsLine,
  wordsOf,
  type ChatRow,
  type PageAsksShown,
} from '@patch/client';
import { icon, type IconName } from './icons.js';
import { drawMessage } from './richText.js';

export interface View {
  root: HTMLElement;
  /** Update the numbers that change with the clock. */
  tick?(now: number): void;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** A button that is only its icon; `name` is what it is called to a screen reader. */
export function iconButton(
  className: string,
  ic: IconName,
  name: string,
  onClick: () => void,
): HTMLButtonElement {
  const b = button(`${className} io`, '', onClick);
  b.setAttribute('aria-label', name);
  b.append(icon(ic));
  return b;
}

/** A button with its icon ahead of its word, for an action an icon alone would leave unclear. */
function labelled(className: string, ic: IconName, text: string, onClick: () => void): HTMLElement {
  const b = button(className, '', onClick);
  b.append(icon(ic), el('span', undefined, text));
  return b;
}

const fill = (cls: string): HTMLDivElement => el('div', `fill ${cls}`);

/** A chat's one-word state as a chip. */
function chip(row: ChatRow): HTMLElement {
  const s = stateOf(row);
  const c = el('span', s === 'waiting' ? 'chip wait' : s === 'idle' ? 'chip idle' : 'chip');
  c.append(el('span', s === 'working' ? 'dot work' : s === 'waiting' ? 'dot wait' : 'dot idle'));
  c.append(document.createTextNode(stateLabel(row)));
  return c;
}

// --- glance cards ----------------------------------------------------------

/** A card is a button: tap it and it is gone from every screen and app. */
export function cardEl(c: GlanceCard, dismiss: (id: string) => void): HTMLElement {
  const card = button('card gc', '', () => dismiss(c.id));
  card.append(el('span', 't', c.text));
  if (c.detail !== undefined) card.append(el('span', 'd', c.detail));
  return card;
}

export function edgeTab(count: number, onClick: () => void): HTMLElement {
  const b = button('edge', '', onClick);
  if (count > 0) b.append(el('span', 'bd', String(count)));
  b.append(el('span', 'v', 'Chats'));
  return b;
}

/** Where the timers go in a view's one top row. */
const barSlot = (): HTMLElement => el('div', 'bar-slot');

// --- idle ------------------------------------------------------------------

export interface IdleProps {
  cards: readonly GlanceCard[];
  /** A device with a microphone and a connection of its own offers calls and chats. */
  interactive: boolean;
  count: number;
  /** The timers and any call under way, under the date. */
  bar: BarProps;
  clock(now: number): { time: string; day: string };
  dismissCard(id: string): void;
  callPatch(): void;
  openChats(): void;
}

export function idleView(p: IdleProps): View {
  const root = fill('i-a');
  const time = el('div', 'time num');
  const day = el('div', 'day');
  root.append(time, day);
  const bar = barView(p.bar);
  if (bar.root.childElementCount > 0) {
    root.classList.add('busy');
    root.append(bar.root);
  }
  if (p.cards.length > 0) {
    const gl = el('div', 'gl');
    gl.append(...p.cards.map((c) => cardEl(c, p.dismissCard)));
    root.append(gl);
  }
  if (p.interactive) {
    const dock = el('div', 'call-dock');
    dock.append(labelled('btn quiet', 'call', 'Patch', p.callPatch));
    root.append(dock, edgeTab(p.count, p.openChats));
  }
  return {
    root,
    tick(now) {
      const c = p.clock(now);
      time.textContent = c.time;
      day.textContent = c.day;
      bar.tick?.(now);
    },
  };
}

// --- a call ----------------------------------------------------------------

export interface CallProps {
  name: string;
  /** "Reconnecting…", "Paused", or empty. */
  note: string;
  cost: LiveCallCost | null;
  elapsedMs(now: number): number;
  turns: readonly CallTurn[];
  muted: boolean;
  mute(): void;
  end(): void;
}

export function formatClock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function callView(p: CallProps): View {
  const root = fill('c-b');
  const top = el('div', 'top');
  const tm = el('span', 'tm num');
  top.append(
    el('span', 'dot live'),
    el('span', 'nm', p.note !== '' ? `${p.name} · ${p.note}` : p.name),
  );
  if (p.cost !== null) top.append(el('span', 'cs num', formatCallCost(p.cost)));
  top.append(barSlot(), tm);
  const tx = el('div', 'tx');
  for (const t of p.turns) {
    const turn = el('div', `turn${t.you ? ' you' : ' pa'}${t.now ? ' now' : ''}`);
    turn.append(el('div', 's', t.who));
    const w = el('div', 'w', t.text);
    if (t.now) w.append(el('span', 'caret'));
    turn.append(w);
    tx.append(turn);
  }
  const dock = el('div', 'dock');
  dock.append(
    iconButton('btn', p.muted ? 'micOff' : 'mic', p.muted ? 'Unmute' : 'Mute', p.mute),
    iconButton('btn end', 'call', 'End', p.end),
  );
  root.append(top, tx, dock);
  return {
    root,
    tick(now) {
      tm.textContent = formatClock(p.elapsedMs(now));
    },
  };
}

// --- the chat list ---------------------------------------------------------

export interface ChatsProps {
  chats: ScreenChats;
  now: number;
  home(): void;
  /** What `home` goes back to: the clock, or the page that is showing. */
  homeName: string;
  /** Null while a call is under way: there is one line. */
  callPatch: (() => void) | null;
  open(chatId: string): void;
}

export function chatsView(p: ChatsProps): View {
  const root = fill('');
  const hd = el('div', 'hd');
  hd.append(iconButton('back', 'back', p.homeName, p.home), el('h1', undefined, 'Chats'));
  hd.append(barSlot());
  if (p.callPatch) hd.append(labelled('btn quiet', 'call', 'Patch', p.callPatch));
  const list = el('div', 'lst2 two');
  const { waiting, working, idle } = p.chats;
  if (waiting.length + working.length + idle.length === 0) {
    list.append(el('div', 'empty', 'No chats yet'));
  }
  if (waiting.length > 0) {
    list.append(el('div', 'grp', 'Waiting on you'));
    for (const r of waiting) {
      const card = el('div', 'card big-row');
      card.style.gridColumn = '1/-1';
      card.style.borderColor = 'var(--permission)';
      const left = el('div');
      left.style.flex = '1';
      const t = el('div', 'disp', chatTitle(r));
      t.style.fontSize = '5.4vmin';
      left.append(t);
      if (r.chatStatus?.message) {
        const st = el('div', 'st', r.chatStatus.message);
        st.style.cssText = 'font-size:3.2vmin;color:var(--ink-3);margin-top:.8vmin';
        left.append(st);
      }
      const open = button('btn pri', 'Open', () => p.open(r.chatId));
      open.style.background = 'var(--permission)';
      open.style.borderColor = 'var(--permission)';
      open.style.color = 'var(--bg-app)';
      card.append(left, open);
      list.append(card);
    }
  }
  if (working.length > 0) {
    list.append(el('div', 'grp', 'Working'));
    for (const r of working) {
      const row = el('div', 'card row');
      row.style.gridTemplateColumns = '1fr auto';
      row.addEventListener('click', () => p.open(r.chatId));
      const left = el('div');
      left.append(el('div', 'tt', chatTitle(r)));
      if (r.chatStatus?.message) left.append(el('div', 'st', r.chatStatus.message));
      const right = el(
        'span',
        'ago',
        relativeTime(r.lastUpdated, { now: p.now, style: 'compact' }),
      );
      row.append(left, right);
      list.append(row);
    }
  }
  if (idle.length > 0) {
    list.append(el('div', 'grp', 'Idle'));
    const box = el('div', 'card');
    box.style.gridColumn = '1/-1';
    for (const r of idle) {
      const row = el('div', 'min-row');
      row.addEventListener('click', () => p.open(r.chatId));
      row.append(el('span', 'dot idle'), document.createTextNode(chatTitle(r)));
      row.append(el('span', 'ago', relativeTime(r.lastUpdated, { now: p.now, style: 'compact' })));
      box.append(row);
    }
    list.append(box);
  }
  root.append(hd, list);
  return { root };
}

// --- one chat --------------------------------------------------------------

/** What the foot of a chat holds: how to talk to it, or the talking under way. */
export type ChatFoot =
  | { kind: 'idle'; call(): void; dictate(): void }
  | {
      kind: 'dictating';
      /** Listening, or working on the words after Send. */
      status: 'starting' | 'listening' | 'transcribing';
      words: string;
      elapsedMs(now: number): number;
      cancel(): void;
      send(): void;
    }
  | {
      kind: 'call';
      label: string;
      /** Whether Patch speaks its answers, or only writes them. */
      speaks: boolean;
      setSpeaks(on: boolean): void;
      cost: LiveCallCost | null;
      muted: boolean;
      words: string;
      elapsedMs(now: number): number;
      mute(): void;
      end(): void;
    };

export interface ChatProps {
  row: ChatRow;
  items: readonly ThreadItem[];
  /** What the chat is doing right now, when it is working. */
  status: string | null;
  foot: ChatFoot;
  /** The page behind the chat, when one is showing. */
  page: string | null;
  back(): void;
  toPage(): void;
  openArtifact(artifactId: string): void;
  /** The reader is near the top: load what came before. */
  earlier(): void;
}

type Talking = Exclude<ChatFoot, { kind: 'idle' }>;

/** What the foot's buttons are drawn from: they are made again only when this changes. */
const footSignature = (f: ChatFoot): string =>
  JSON.stringify([
    f.kind,
    'status' in f && f.status,
    'muted' in f && [f.muted, f.speaks, f.label, f.cost],
  ]);

function waveEl(): HTMLElement {
  const wave = el('div', 'wave');
  for (let i = 0; i < 7; i++) wave.append(el('i'));
  return wave;
}

/** The buttons of the talking under way. */
function talkButtons(f: Talking): HTMLElement[] {
  if (f.kind === 'dictating') {
    const send = iconButton('btn pri', 'send', 'Send', f.send);
    send.disabled = f.status !== 'listening';
    return [iconButton('btn', 'close', 'Cancel', f.cancel), send];
  }
  const speak = iconButton('btn speak', f.speaks ? 'speak' : 'speakOff', 'Speak', () =>
    f.setSpeaks(!f.speaks),
  );
  speak.setAttribute('aria-pressed', String(f.speaks));
  speak.append(el('span', undefined, 'Speak'));
  return [
    speak,
    iconButton('btn', f.muted ? 'micOff' : 'mic', f.muted ? 'Unmute' : 'Mute', f.mute),
    iconButton('btn end', 'call', 'End', f.end),
  ];
}

export interface ChatView extends View {
  /** Draw what changed, leaving the reader where they were in the thread. */
  sync(p: ChatProps): void;
}

/** How close to an end of the thread counts as being there, in px. */
const NEAR = 60;

export function chatView(first: ChatProps): ChatView {
  let p = first;
  const root = fill('cd');
  const hd = el('div', 'hd');
  const slot = barSlot();
  const wrap = el('div', 'thread');
  const msgs = el('div', 'msgs');
  const latest = iconButton('btn latest', 'down', 'Latest', () => {
    follow = true;
    settle();
  });
  latest.hidden = true;
  wrap.append(msgs, latest);
  const status = el('div', 'm tool now');
  const foot = el('div', 'foot');
  root.append(hd, wrap, foot);

  /** Whether the thread keeps to its newest line; scrolling up lets go of it. */
  let follow = true;
  const atEnd = (): void => {
    latest.hidden = follow;
    wrap.classList.toggle('up', !follow);
  };
  const settle = (): void => {
    if (follow) msgs.scrollTop = msgs.scrollHeight;
    atEnd();
  };
  msgs.addEventListener('scroll', () => {
    follow = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < NEAR;
    atEnd();
    if (!follow && msgs.scrollTop < msgs.clientHeight) p.earlier();
  });
  // Turning the tablet, or the foot growing, resizes the thread under the reader.
  new ResizeObserver(() => settle()).observe(msgs);

  const drawn = new Map<string, { node: HTMLElement; text: string }>();
  let firstKey: string | undefined;
  const drawItems = (): void => {
    const prepended = firstKey !== undefined && p.items[0]?.key !== firstKey;
    const fromEnd = msgs.scrollHeight - msgs.scrollTop;
    const keep = new Set(p.items.map((i) => i.key));
    for (const [key, d] of drawn) {
      if (!keep.has(key)) {
        d.node.remove();
        drawn.delete(key);
      }
    }
    let after: Element | null = null;
    for (const it of p.items) {
      let d = drawn.get(it.key);
      if (!d) {
        const cls = { me: 'm me', agent: 'm ag', tool: 'm tool', artifact: 'card made' }[it.kind];
        const id = it.artifactId;
        d = {
          node: id ? labelled(cls, 'page', '', () => p.openArtifact(id)) : el('div', cls),
          text: '',
        };
        drawn.set(it.key, d);
      }
      if (d.text !== it.text) {
        if (it.kind === 'artifact') d.node.querySelector('span')!.textContent = it.text;
        else if (it.kind === 'tool') d.node.textContent = it.text;
        else drawMessage(d.node, it.text);
        d.text = it.text;
      }
      const want: Element | null =
        after === null ? msgs.firstElementChild : after.nextElementSibling;
      if (want !== d.node) msgs.insertBefore(d.node, want);
      after = d.node;
    }
    if (p.status === null) status.remove();
    else {
      if (status.textContent !== p.status) status.textContent = p.status;
      if (msgs.lastElementChild !== status) msgs.append(status);
    }
    firstKey = p.items[0]?.key;
    if (prepended && !follow) msgs.scrollTop = msgs.scrollHeight - fromEnd;
  };

  let headIs = '';
  const drawHead = (): void => {
    const is = JSON.stringify([chatTitle(p.row), stateLabel(p.row), p.page]);
    if (is === headIs) return;
    headIs = is;
    hd.replaceChildren(
      iconButton('back', 'back', 'Chats', () => p.back()),
      el('h1', undefined, chatTitle(p.row)),
    );
    if (stateOf(p.row) === 'working') hd.append(chip(p.row));
    hd.append(slot);
    if (p.page !== null) hd.append(button('btn page', p.page, () => p.toPage()));
  };

  let footIs = '';
  let num: HTMLElement | null = null;
  let words: HTMLElement | null = null;
  const drawFoot = (): void => {
    const f = p.foot;
    root.classList.toggle('talking', f.kind !== 'idle');
    const is = footSignature(f);
    if (is !== footIs) {
      footIs = is;
      num = el('span', 'num');
      words = null;
      const acts = el('div', 'acts');
      if (f.kind === 'idle') {
        foot.replaceChildren(acts);
        acts.append(
          labelled('btn pri', 'call', 'Call', f.call),
          labelled('btn tint', 'mic', 'Dictate', f.dictate),
        );
      } else {
        const box = el('div', 'dict');
        const tp = el('div', 'tp');
        const muted = f.kind !== 'dictating' && f.muted;
        if (!muted) tp.append(waveEl());
        tp.append(
          f.kind === 'dictating'
            ? f.status === 'transcribing'
              ? 'Transcribing'
              : 'Listening'
            : f.label,
        );
        if (f.kind !== 'dictating' && f.cost) tp.append(el('span', 'cs', formatCallCost(f.cost)));
        tp.append(num);
        words = el('div', 'w');
        box.append(tp, words);
        acts.append(...talkButtons(f));
        foot.replaceChildren(box, acts);
      }
    }
    if (words && 'words' in f) {
      words.hidden = f.words === '';
      if (words.textContent !== f.words) {
        words.textContent = f.words;
        words.scrollTop = words.scrollHeight;
      }
    }
  };

  const sync = (next: ChatProps): void => {
    p = next;
    drawHead();
    drawItems();
    drawFoot();
    settle();
  };
  sync(first);
  return {
    root,
    sync,
    tick(now) {
      if (num && 'elapsedMs' in p.foot) {
        num.textContent = formatDuration(p.foot.elapsedMs(now), 'clock');
      }
    },
  };
}

// --- the bar over everything but the clock -----------------------------------

export interface BarProps {
  timers: readonly ScreenTimer[];
  skewMs: number;
  /** A call under way that the screen is not showing; tapping it goes back to it. */
  call: string | null;
  open(timerId: string): void;
  toCall(): void;
}

/** The running timers, soonest first. */
export function barView(p: BarProps): View {
  const root = el('div', 'bar-t');
  if (p.call !== null) {
    const c = button('tchip call', '', p.toCall);
    c.setAttribute('aria-label', p.call);
    c.append(el('span', 'dot live'), icon('call'));
    root.append(c);
  }
  const chips = p.timers.map((t, i) => {
    const b = button(t.state === 'paused' ? 'tchip paused' : 'tchip', '', () => p.open(t.id));
    b.classList.toggle('past1', i >= 1);
    b.classList.toggle('past3', i >= 3);
    const time = el('span', 'tm num');
    b.append(el('span', 'n', timerName(t)), time);
    root.append(b);
    return { t, time };
  });
  // Where there is room for only some of them (an artifact's row), the rest are behind a count.
  for (const [cls, room] of [
    ['upright', 1],
    ['wide', 3],
  ] as const) {
    if (p.timers.length <= room) continue;
    const count = `+${p.timers.length - room}`;
    const more = button(`tmore ${cls}`, count, () => {
      const all = root.classList.toggle('all');
      more.replaceChildren(all ? icon('close') : count);
      more.setAttribute('aria-label', all ? 'Fewer timers' : 'More timers');
    });
    more.setAttribute('aria-label', 'More timers');
    root.append(more);
  }
  return {
    root,
    tick(now) {
      for (const { t, time } of chips) {
        time.textContent = formatDuration(leftMs(t, now, p.skewMs), 'clock');
      }
    },
  };
}

// --- an artifact --------------------------------------------------------------

/** Something said in the chat, floating over the artifact. */
export interface Line {
  key: string;
  you: boolean;
  text: string;
}

export interface ArtifactProps {
  back(): void;
  /** How to talk to the chat that made it, or the talking under way. */
  foot: ChatFoot;
  /** The chat's newest answer, and what is being heard. */
  said: readonly Line[];
  clock(now: number): string;
}

export interface ArtifactView extends View {
  sync(next: ArtifactProps): void;
}

/** How long what was said stays up: a moment to look over, and the time it takes to read. */
export const readingMs = (said: readonly Line[]): number =>
  Math.min(30_000, 8000 + 60 * said.reduce((n, l) => n + l.text.length, 0));

export interface PageAskView {
  root: HTMLElement;
  show(asked: PageAsksShown): void;
  /** The page is not the one showing. */
  away(away: boolean): void;
}

/** What a page puts to its agent, over the page's foot: the bar that asks, or one quiet line once it sends by itself. */
export function pageAskView(
  send: () => void,
  discard: () => void,
  reachedEnd: () => void,
): PageAskView {
  const root = el('div', 'page-ask');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Send');
  const text = el('div', 'page-ask-text');
  const go = button('btn pri', 'Send', send);
  const no = button('btn', 'Discard', discard);
  root.append(text, no, go);
  let unwatch = (): void => undefined;
  let drawn: PageAsksShown['asks'] = [];
  let any = false;
  let hidden = false;
  const draw = (): void => void (root.hidden = hidden || !any);
  draw();
  return {
    root,
    show: (asked) => {
      const { asks, ready, why } = asked;
      const line = sendsLine(asked);
      const asking = asks.length > 0;
      any = asking || line !== null;
      root.classList.toggle('page-sends', !asking);
      no.hidden = go.hidden = !asking;
      go.disabled = !ready;
      draw();
      if (!asking) {
        unwatch();
        unwatch = () => undefined;
        drawn = asks;
        text.textContent = line;
        return;
      }
      if (asks === drawn) return;
      drawn = asks;
      unwatch();
      const head = why === null ? null : ASK_WHY[why];
      text.replaceChildren(
        ...(head === null ? [] : [el('div', 'page-ask-from', head)]),
        ...wordsOf(asks).map((line) => el('div', '', line)),
      );
      unwatch = watchEndShown(text, reachedEnd);
    },
    away: (is) => {
      hidden = is;
      draw();
    },
  };
}

/**
 * The one row over an artifact, which has the rest of the screen (it is in the page's box). What
 * is said floats over its lower part until it has had time to be read. A tap on it goes to the
 * chat, and a swipe takes it away.
 */
export function artifactView(first: ArtifactProps): ArtifactView {
  let p = first;
  const root = fill('av');
  const hd = el('div', 'hd');
  const clock = el('span', 'clock num');
  const ctl = el('div', 'ctl');
  const over = el('div', 'said gone');
  hd.append(
    iconButton('back', 'back', 'Back', () => p.back()),
    clock,
    barSlot(),
    ctl,
  );
  root.append(hd, over);

  const chat = iconButton('btn', 'read', 'Chat', () => (up() ? putAway() : showAll()));
  const up = (): boolean => !over.classList.contains('gone');
  let fading: ReturnType<typeof setTimeout> | undefined;
  const hide = (): void => {
    clearTimeout(fading);
    over.classList.add('gone');
    chat.setAttribute('aria-expanded', 'false');
  };
  const show = (): void => {
    clearTimeout(fading);
    over.classList.remove('gone');
    chat.classList.remove('fresh');
    chat.setAttribute('aria-expanded', 'true');
    // What is being dictated stays until it is sent.
    if (p.foot.kind === 'dictating') return;
    fading = setTimeout(() => {
      hide();
      // It went by itself, so nobody may have seen the answer.
      chat.classList.toggle('fresh', p.said.at(-1)?.you === false);
    }, readingMs(p.said));
  };
  const putAway = (): void => {
    hide();
    chat.classList.remove('fresh');
  };
  over.addEventListener('click', () => p.back());
  over.addEventListener('scroll', () => up() && show(), { capture: true, passive: true });

  let saidIs = JSON.stringify(first.said);
  /** What was said when nothing was being dictated: dropping a dictation brings nothing new. */
  let settledIs = saidIs;
  const lines = new Map<string, { node: HTMLElement; text: string }>();
  const allSwiped = (): boolean => p.said.every((s) => lines.get(s.key)?.node.hidden);
  const showAll = (): void => {
    for (const l of lines.values()) l.node.hidden = false;
    show();
  };
  const drawSaid = (): void => {
    for (const [key, l] of lines) {
      if (p.said.some((s) => s.key === key)) continue;
      l.node.remove();
      lines.delete(key);
    }
    for (const s of p.said) {
      let l = lines.get(s.key);
      if (!l) {
        const node = el('div', s.you ? 'm me' : 'm ag');
        swipeAway(node, () => {
          node.hidden = true;
          if (allSwiped()) putAway();
        });
        l = { node, text: '' };
        lines.set(s.key, l);
      }
      if (l.text !== s.text) {
        drawMessage(l.node, s.text);
        l.text = s.text;
      }
      over.append(l.node);
    }
  };

  let ctlIs = '';
  const drawControls = (): void => {
    const f = p.foot;
    const is = footSignature(f);
    if (is !== ctlIs) {
      ctlIs = is;
      if (f.kind === 'idle') {
        ctl.replaceChildren(
          chat,
          iconButton('btn', 'mic', 'Dictate', f.dictate),
          iconButton('btn', 'call', 'Call', f.call),
        );
      } else {
        const label = f.kind === 'call' ? f.label : 'Listening';
        const wave = waveEl();
        wave.setAttribute('role', 'img');
        wave.setAttribute('aria-label', label);
        const quiet = f.kind === 'call' ? f.muted : f.status !== 'listening';
        wave.classList.toggle('still', quiet);
        ctl.replaceChildren(wave, ...talkButtons(f));
      }
    }
    chat.hidden = p.said.length === 0;
  };

  const sync = (next: ArtifactProps): void => {
    p = next;
    drawControls();
    const is = JSON.stringify(p.said);
    if (is === saidIs) return;
    const dictating = p.foot.kind === 'dictating';
    const fresh = dictating || is !== settledIs;
    saidIs = is;
    if (!dictating) settledIs = is;
    if (fresh && p.said.length > 0) {
      drawSaid();
      if (!allSwiped()) show();
    } else {
      hide();
      drawSaid();
    }
  };
  drawControls();
  drawSaid();
  if (first.foot.kind !== 'idle' && first.said.length > 0) show();
  return {
    root,
    sync,
    tick(now) {
      clock.textContent = p.clock(now);
    },
  };
}

// --- a page ----------------------------------------------------------------

export interface PageTab {
  id: string;
  title: string;
  on: boolean;
}

export interface PageProps {
  tabs: readonly PageTab[];
  cards: readonly GlanceCard[];
  fullscreen: boolean;
  interactive: boolean;
  count: number;
  select(id: string): void;
  dismissPage(id: string): void;
  dismissCard(id: string): void;
  openChats(): void;
}

export function pageView(p: PageProps): View {
  const root = fill('');
  if (p.fullscreen) return { root };
  const tabs = el('div', 'tabs');
  for (const t of p.tabs) {
    const tab = el('div', t.on ? 'tab on' : 'tab');
    tab.append(document.createTextNode(t.title));
    tab.append(iconButton('x', 'close', `Close ${t.title}`, () => p.dismissPage(t.id)));
    tab.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('button')) p.select(t.id);
    });
    tabs.append(tab);
  }
  tabs.append(barSlot());
  if (p.interactive) {
    const chats = iconButton('back', 'read', 'Chats', p.openChats);
    if (p.count > 0) chats.append(el('span', 'bd', String(p.count)));
    tabs.append(chats);
  }
  root.append(tabs);
  if (p.cards.length > 0) {
    const strip = el('div', 'strip');
    strip.append(...p.cards.map((c) => cardEl(c, p.dismissCard)));
    root.append(strip);
  }
  return { root };
}

// --- a timer ---------------------------------------------------------------

const RING = 282.7;

export interface TimerProps {
  timer: ScreenTimer;
  skewMs: number;
  interactive: boolean;
  count: number;
  plus(): void;
  pause(): void;
  cancel(): void;
  openChats(): void;
  /** Opened from the bar: how to go back to what was showing. */
  back?: () => void;
}

export function timerView(p: TimerProps): View {
  const t = p.timer;
  const root = fill('tm-a');
  if (p.back) root.append(iconButton('back tm-back', 'back', 'Back', p.back));
  root.append(el('div', 'tl', timerName(t)));
  const rg = el('div', 'rg');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  const circle = (stroke: string): SVGCircleElement => {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    for (const [k, v] of Object.entries({
      cx: '50',
      cy: '50',
      r: '45',
      fill: 'none',
      stroke,
      'stroke-width': '3.2',
    })) {
      c.setAttribute(k, v);
    }
    return c;
  };
  const fg = circle('var(--accent)');
  fg.setAttribute('stroke-linecap', 'round');
  svg.append(circle('var(--line)'), fg);
  const inner = el('div', 'in');
  const rn = el('div', 'rn num');
  inner.append(rn);
  if (t.kind === 'timer') inner.append(el('div', 'rs', `of ${formatTotal(t.totalMs)}`));
  rg.append(svg, inner);
  const row = el('div', 'trow');
  if (t.kind === 'timer') {
    row.append(
      button('btn', '+1 min', p.plus),
      iconButton(
        'btn',
        t.state === 'paused' ? 'play' : 'pause',
        t.state === 'paused' ? 'Resume' : 'Pause',
        p.pause,
      ),
    );
  }
  row.append(iconButton('btn quiet', 'close', 'Cancel', p.cancel));
  root.append(rg, row);
  if (p.interactive && !p.back) root.append(edgeTab(p.count, p.openChats));
  return {
    root,
    tick(now) {
      rn.textContent = formatDuration(leftMs(t, now, p.skewMs), 'clock');
      // Hours, minutes and seconds are smaller, to stay inside the ring.
      rn.classList.toggle('hours', rn.textContent.split(':').length > 2);
      fg.setAttribute('stroke-dasharray', `${RING * fractionLeft(t, now, p.skewMs)} ${RING}`);
    },
  };
}

// --- the alarm -------------------------------------------------------------

export interface AlarmProps {
  timer: ScreenTimer;
  stop(): void;
  snooze(): void;
  /** How long a snooze is, in words. */
  snoozeFor: string;
}

export function alarmView(p: AlarmProps): View {
  const root = fill('al al-c');
  const pulse = el('div', 'pulse');
  pulse.append(icon('bell'));
  const l = el('div', 'l', p.timer.kind === 'alarm' ? 'Alarm' : 'Timer done');
  const row = el('div', 'row');
  const later = labelled('btn', 'snooze', p.snoozeFor, p.snooze);
  later.setAttribute('aria-label', `Snooze ${p.snoozeFor}`);
  row.append(later, button('btn pri', 'Stop', p.stop));
  root.append(pulse, el('div', 'w', timerName(p.timer)), l, row);
  return { root };
}
