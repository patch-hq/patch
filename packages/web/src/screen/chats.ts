// What the Chats list shows (spec/16 § Screens): chats grouped by what they ask
// of the person at the screen. Pure functions over the chat rows so they can be
// tested without a browser.

import { groupChats } from '../lib/chatGroups.js';
import { matchesStateFilter } from '@patch/client';
import { type ChatEventEntry, type ChatRow } from '@patch/client';
import { count, stripMarkdown } from '@patch/wire';

export interface ScreenChats {
  /** Paused on the user (a question, a permission) or failed: they come first. */
  waiting: ChatRow[];
  working: ChatRow[];
  idle: ChatRow[];
}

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
    idle: idle.sort(byActivity),
  };
}

/**
 * `next` in the order `was` showed it, so a list being read does not move under the finger: a chat
 * changes place only when it changes group, and joins the end of the new one.
 */
export function inOrderOf(was: ScreenChats, next: ScreenChats): ScreenChats {
  const hold = (key: keyof ScreenChats): ChatRow[] => {
    const at = new Map(was[key].map((r, i) => [r.chatId, i]));
    const place = (r: ChatRow): number => at.get(r.chatId) ?? at.size;
    return [...next[key]].sort((a, b) => place(a) - place(b));
  };
  return { waiting: hold('waiting'), working: hold('working'), idle: hold('idle') };
}

/** Chats that are not idle: the count on the Chats edge tab. */
export function activeCount(c: ScreenChats): number {
  return c.waiting.length + c.working.length;
}

export function chatTitle(r: ChatRow): string {
  return r.name ?? r.preview ?? 'New chat';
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
  /** Stays the same while the item grows or older ones load above it. */
  key: string;
  kind: 'me' | 'agent' | 'tool' | 'artifact';
  /** A message's markdown, the line for a run of tool calls, or an artifact's title. */
  text: string;
  artifactId?: string;
}

/** A page the chat published, which the screen can open. */
export interface ChatArtifact {
  artifactId: string;
  title: string;
  url: string;
  /** When it was last published (ms). */
  updatedAt: number;
}

/** The chat's artifacts, the one published last at the end. */
export function chatArtifacts(entries: readonly ChatEventEntry[]): ChatArtifact[] {
  return entries
    .filter((e) => e.kind === 'artifact' && e.artifactRef?.kind === 'artifact')
    .sort((a, b) => a.seq! - b.seq!)
    .map((e) => ({
      artifactId: e.artifactId!,
      title: e.artifactTitle!,
      url: e.artifactUrl!,
      updatedAt: e.messageAt!,
    }));
}

/** The chat's turns, oldest first, with each run of tool calls folded into one line. */
export function threadItems(entries: readonly ChatEventEntry[]): ThreadItem[] {
  const items: ThreadItem[] = [];
  let tools = 0;
  let toolKey = '';
  const flush = (): void => {
    if (tools > 0) items.push({ key: toolKey, kind: 'tool', text: `Used ${count(tools, 'tool')}` });
    tools = 0;
  };
  entries.forEach((e, i) => {
    const key = `${e.seq ?? `new${i}`}`;
    if (e.kind === 'tool_call') {
      if (tools === 0) toolKey = `t${key}`;
      tools += 1;
      return;
    }
    if (e.kind === 'artifact' && e.artifactRef?.kind === 'artifact') {
      flush();
      const artifactId = e.artifactId!;
      items.push({ key: `a${artifactId}`, kind: 'artifact', text: e.artifactTitle!, artifactId });
      return;
    }
    if (e.kind !== 'message' || (e.role !== 'user' && e.role !== 'assistant')) return;
    const text = (e.content ?? '').trim();
    if (text === '') return;
    flush();
    items.push({ key, kind: e.role === 'user' ? 'me' : 'agent', text });
  });
  flush();
  return items;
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

/** The last thing the user said and the chat's newest answer to it. */
export function lastSaid(
  items: readonly ThreadItem[],
): { key: string; you: boolean; text: string }[] {
  const said = items.filter((i) => i.kind === 'me' || i.kind === 'agent');
  const me = said.map((i) => i.kind).lastIndexOf('me');
  const answer = said.slice(me + 1).at(-1);
  return [said[me], answer]
    .filter((i) => i !== undefined)
    .map((i) => ({ key: i.key, you: i.kind === 'me', text: i.text }));
}
