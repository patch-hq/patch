// The display page's layouts (the approved tablet design, spec/16 § Screens):
// idle, a call, the chat list, one chat (and dictating into it), a page, a timer
// and the alarm. Each builder returns its DOM and, where it shows a changing
// number, a `tick` that updates it in place. No state lives here: the page hands
// each view what to show and what its buttons do.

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
import { formatDuration, relativeTime, type ChatRow } from '@patch/client';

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

// --- idle ------------------------------------------------------------------

export interface IdleProps {
  cards: readonly GlanceCard[];
  /** A device with a microphone and a connection of its own offers calls and chats. */
  interactive: boolean;
  count: number;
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
  if (p.cards.length > 0) {
    const gl = el('div', 'gl');
    gl.append(...p.cards.map((c) => cardEl(c, p.dismissCard)));
    root.append(gl);
  }
  if (p.interactive) {
    const dock = el('div', 'call-dock');
    dock.append(button('btn quiet', 'Call Patch', p.callPatch));
    root.append(dock, edgeTab(p.count, p.openChats));
  }
  return {
    root,
    tick(now) {
      const c = p.clock(now);
      time.textContent = c.time;
      day.textContent = c.day;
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
  top.append(tm);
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
  dock.append(button('btn', p.muted ? 'Unmute' : 'Mute', p.mute), button('btn end', 'End', p.end));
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
  callPatch(): void;
  open(chatId: string): void;
}

export function chatsView(p: ChatsProps): View {
  const root = fill('');
  const hd = el('div', 'hd');
  hd.append(button('back', 'Clock', p.home), el('h1', undefined, 'Chats'));
  hd.append(button('btn quiet', 'Call Patch', p.callPatch));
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
      const right = el('div', 'rcol');
      right.append(
        chip(r),
        el('span', 'ago', relativeTime(r.lastUpdated, { now: p.now, style: 'compact' })),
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

export interface DictationProps {
  /** What has been heard so far. */
  words: string;
  /** Listening, or working on the words after Send. */
  status: 'starting' | 'listening' | 'transcribing';
  elapsedMs(now: number): number;
  cancel(): void;
  send(): void;
}

export interface ChatProps {
  row: ChatRow;
  items: readonly ThreadItem[];
  /** The chat's last word on what it is doing, when it has one. */
  status: string | null;
  dictation: DictationProps | null;
  back(): void;
  call(): void;
  dictate(): void;
}

export function chatView(p: ChatProps): View {
  const root = fill('cd');
  const hd = el('div', 'hd');
  hd.append(button('back', 'Chats', p.back), el('h1', undefined, chatTitle(p.row)), chip(p.row));
  root.append(hd);
  if (p.status !== null) {
    const prog = el('div', 'card prog');
    const l = el('div', 'l');
    l.append(el('span', undefined, p.status));
    prog.append(l);
    root.append(prog);
  } else {
    root.append(el('div'));
  }
  const msgs = el('div', 'msgs');
  for (const it of p.items) {
    if (it.kind === 'me') msgs.append(el('div', 'm me', it.text));
    else if (it.kind === 'tool') msgs.append(el('div', 'm tool', it.text));
    else {
      const m = el('div', 'm ag');
      if (it.who) m.append(el('div', 's', it.who));
      m.append(document.createTextNode(it.text));
      msgs.append(m);
    }
  }
  root.append(msgs);
  let tick: View['tick'];
  const d = p.dictation;
  if (d === null) {
    const acts = el('div', 'acts');
    acts.append(
      button('btn pri', 'Call this chat', p.call),
      button('btn tint', 'Dictate', p.dictate),
    );
    root.append(acts);
  } else {
    const wrap = el('div');
    const box = el('div', 'dict');
    const tp = el('div', 'tp');
    const wave = el('div', 'wave');
    for (let i = 0; i < 7; i++) wave.append(el('i'));
    const num = el('span', 'num');
    tp.append(
      wave,
      document.createTextNode(d.status === 'transcribing' ? 'Transcribing' : 'Listening'),
      num,
    );
    const w = el('div', 'w', d.words);
    if (d.status !== 'transcribing') w.append(el('span', 'caret'));
    box.append(tp, w);
    const acts = el('div', 'acts');
    acts.style.alignItems = 'center';
    const cancel = button('btn', 'Cancel', d.cancel);
    const ring = el('div', 'holdbig');
    ring.style.flex = 'none';
    ring.append(el('div', 'ring', 'Dictate'));
    const send = button('btn pri', 'Send', d.send);
    if (d.status !== 'listening') send.disabled = true;
    acts.append(cancel, ring, send);
    wrap.append(box, acts);
    root.append(wrap);
    tick = (now) => {
      const s = Math.floor(d.elapsedMs(now) / 1000);
      num.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
  }
  return { root, ...(tick ? { tick } : {}) };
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
  callPatch(): void;
  openChats(): void;
}

export function pageView(p: PageProps): View {
  const root = fill('');
  if (p.fullscreen) return { root };
  const tabs = el('div', 'tabs');
  for (const t of p.tabs) {
    const tab = el('div', t.on ? 'tab on' : 'tab');
    tab.append(document.createTextNode(t.title));
    tab.append(button('x', '×', () => p.dismissPage(t.id)));
    tab.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('button')) p.select(t.id);
    });
    tabs.append(tab);
  }
  if (p.interactive) tabs.append(el('span', 'sp'), button('btn quiet', 'Call Patch', p.callPatch));
  root.append(tabs);
  if (p.cards.length > 0) {
    const strip = el('div', 'strip');
    strip.append(...p.cards.map((c) => cardEl(c, p.dismissCard)));
    root.append(strip);
  }
  if (p.interactive) root.append(edgeTab(p.count, p.openChats));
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
}

export function timerView(p: TimerProps): View {
  const t = p.timer;
  const root = fill('tm-a');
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
  svg.append(circle('var(--bg-soft)'), fg);
  const inner = el('div', 'in');
  const rn = el('div', 'rn num');
  inner.append(rn);
  if (t.kind === 'timer') inner.append(el('div', 'rs', `of ${formatTotal(t.totalMs)}`));
  rg.append(svg, inner);
  const row = el('div', 'trow');
  if (t.kind === 'timer') {
    row.append(
      button('btn', '+1 min', p.plus),
      button('btn', t.state === 'paused' ? 'Resume' : 'Pause', p.pause),
    );
  }
  row.append(button('btn quiet', 'Cancel', p.cancel));
  root.append(rg, row);
  if (p.interactive) root.append(edgeTab(p.count, p.openChats));
  return {
    root,
    tick(now) {
      rn.textContent = formatDuration(leftMs(t, now, p.skewMs), 'clock');
      fg.setAttribute('stroke-dasharray', `${RING * fractionLeft(t, now, p.skewMs)} ${RING}`);
    },
  };
}

// --- the alarm -------------------------------------------------------------

export interface AlarmProps {
  timer: ScreenTimer;
  stop(): void;
  snooze(): void;
  snoozeLabel: string;
}

export function alarmView(p: AlarmProps): View {
  const root = fill('al al-c');
  const pulse = el('div', 'pulse');
  pulse.append(el('div', 'w', timerName(p.timer)));
  const l = el('div', 'l', p.timer.kind === 'alarm' ? 'Alarm' : 'Timer done');
  l.style.color = 'var(--ink-3)';
  const row = el('div', 'row');
  row.append(button('btn', p.snoozeLabel, p.snooze), button('btn pri', 'Stop', p.stop));
  root.append(pulse, l, row);
  return { root };
}
