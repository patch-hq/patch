// The words of ONE call, for Patch Voice's call screen (spec/07 § Voice-only app →
// What it shows): what was heard and the replies, from this call and no earlier.
//
// Patch Voice asks for no history, so the chat's timeline holds only what the feed
// carries: the page the server sends when a chat is followed (which can reach back
// before the call) and everything said since. The call's baseline — the chat's last
// seq when the call began — cuts the first off.

import type { ChatEventEntry } from '../stores/chatStore';

export interface CallWord {
  key: string;
  who: 'you' | 'them';
  text: string;
}

/** Where a call started: the chat's last seq, and the clock. */
export interface CallBaseline {
  seq: number;
  at: number;
}

/** What `timeline` says since `baseline`, in order. */
export function callWords(timeline: readonly ChatEventEntry[], baseline: CallBaseline): CallWord[] {
  const out: CallWord[] = [];
  for (const e of timeline) {
    if (e.kind !== 'message' || (e.role !== 'user' && e.role !== 'assistant')) continue;
    if (e.queued === true) continue;
    const text = (e.content ?? '').trim();
    if (text === '') continue;
    if (e.seq !== undefined && e.seq <= baseline.seq) continue;
    if (e.messageAt !== undefined && e.messageAt < baseline.at) continue;
    out.push({
      key: e.key ?? e.localId ?? `${e.seq ?? 'x'}-${out.length}`,
      who: e.role === 'user' ? 'you' : 'them',
      text,
    });
  }
  return out;
}

const baselines = new Map<string, CallBaseline>();

/** Record where call `callId` began, once. */
export function noteCallStart(callId: string, baseline: CallBaseline): void {
  if (!baselines.has(callId)) baselines.set(callId, baseline);
}

/** Where call `callId` began, or null when this app never saw it start. */
export function baselineOf(callId: string): CallBaseline | null {
  return baselines.get(callId) ?? null;
}
