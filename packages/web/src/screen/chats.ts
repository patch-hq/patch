// What the Chats list shows (spec/16 § Screens): chats grouped by what they ask
// of the person at the screen. Pure functions over the chat rows so they can be
// tested without a browser.

import { groupChats } from '../lib/chatGroups.js';
import { matchesStateFilter } from '../lib/chatGroups.js';
import { relativeTime } from '../lib/relativeTime.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import type { ChatEventEntry } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';
import { count } from '@patch/wire';

export interface ScreenChats {
  /** Paused on the user (a question, a permission) or failed: they come first. */
  waiting: ChatRow[];
  working: ChatRow[];
  idle: ChatRow[];
}

/** How many idle chats the compact list holds. */
export const IDLE_LIMIT = 8;

/** The active chats, grouped; most recent activity first within each group. */
export function groupForScreen(all: ChatRow[]): ScreenChats {
  const g = groupChats(all);
  const rows = [...g.pinned, ...g.folders.flatMap((f) => f.rows)];
  if (g.manager) rows.push(g.manager);
  const byActivity = (a: ChatRow, b: ChatRow): number =>
    b.lastUpdated - a.lastUpdated || a.chatId.localeCompare(b.chatId);
  const waiting: ChatRow[] = [];
  const working: ChatRow[] = [];
  const idle: ChatRow[] = [];
  for (const r of rows) {
    if (matchesStateFilter(r, 'waiting') || matchesStateFilter(r, 'failed')) waiting.push(r);
    else if (matchesStateFilter(r, 'working')) working.push(r);
    else idle.push(r);
  }
  return {
    waiting: waiting.sort(byActivity),
    working: working.sort(byActivity),
    idle: idle.sort(byActivity).slice(0, IDLE_LIMIT),
  };
}

/** Chats that are not idle: the count on the Chats edge tab. */
export function activeCount(c: ScreenChats): number {
  return c.waiting.length + c.working.length;
}

export function chatTitle(r: ChatRow): string {
  return r.name ?? r.preview ?? 'New chat';
}

/** "just now", "6m", "1h", "3d": the compact age the list shows. */
export function ago(ms: number, now: number): string {
  return relativeTime(ms, { now }).replace(' ago', '');
}

export type ChatState = 'waiting' | 'working' | 'idle';

export function stateOf(r: ChatRow): ChatState {
  if (matchesStateFilter(r, 'waiting') || matchesStateFilter(r, 'failed')) return 'waiting';
  if (matchesStateFilter(r, 'working')) return 'working';
  return 'idle';
}

export function stateLabel(r: ChatRow): string {
  const s = stateOf(r);
  if (s === 'waiting') return r.chatStatus?.state === 'failed' ? 'Failed' : 'Waiting on you';
  return s === 'working' ? 'Working' : 'Idle';
}

export interface ThreadItem {
  kind: 'me' | 'agent' | 'tool';
  who?: string;
  text: string;
}

const THREAD_ITEMS = 6;

/** The chat's latest turns, with each run of tool calls folded into one line. */
export function threadItems(
  entries: readonly ChatEventEntry[],
  limit = THREAD_ITEMS,
): ThreadItem[] {
  const items: ThreadItem[] = [];
  let tools = 0;
  const flush = (): void => {
    if (tools > 0) items.push({ kind: 'tool', text: `Used ${count(tools, 'tool')}` });
    tools = 0;
  };
  for (const e of entries) {
    if (e.kind === 'tool_call') {
      tools += 1;
      continue;
    }
    if (e.kind !== 'message' || (e.role !== 'user' && e.role !== 'assistant')) continue;
    const text = stripMarkdown(e.content ?? '').trim();
    if (text === '') continue;
    flush();
    items.push(e.role === 'user' ? { kind: 'me', text } : { kind: 'agent', text });
  }
  flush();
  return items.slice(-limit);
}

export interface CallTurn {
  who: string;
  text: string;
  you: boolean;
  /** Still being spoken or heard. */
  now: boolean;
}

const CALL_TURNS = 3;

/**
 * The call's captions: the last turns of the chat it is on (the agent's reply
 * grows as it streams), then the words the user is saying right now.
 */
export function callTurns(
  entries: readonly ChatEventEntry[],
  hearing: string,
  lastLine: string,
  lastSpeaker: string,
): CallTurn[] {
  const turns: CallTurn[] = [];
  for (const e of entries) {
    if (e.kind !== 'message' || (e.role !== 'user' && e.role !== 'assistant')) continue;
    const text = stripMarkdown(e.content ?? '').trim();
    if (text === '') continue;
    turns.push({
      who: e.role === 'user' ? 'You' : 'Patch',
      text,
      you: e.role === 'user',
      now: e.streaming === true,
    });
  }
  if (hearing.trim() !== '') turns.push({ who: 'You', text: hearing.trim(), you: true, now: true });
  const shown = turns.slice(-CALL_TURNS);
  if (shown.length === 0 && lastLine.trim() !== '') {
    const you = lastSpeaker === 'YOU';
    return [{ who: you ? 'You' : 'Patch', text: lastLine.trim(), you, now: true }];
  }
  return shown;
}
