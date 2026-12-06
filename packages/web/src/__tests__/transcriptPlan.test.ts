import { describe, expect, it } from 'vitest';
import {
  deriveTranscript,
  newPlanState,
  planRows,
  type PlanItem,
} from '../chat/derive/transcriptPlan.js';
import type { ChatEventEntry } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

const msg = (seq: number, role: 'user' | 'assistant', extra: Partial<ChatEventEntry> = {}) =>
  ({ kind: 'message', seq, role, content: `m${seq}`, ...extra }) as ChatEventEntry;
const error = (seq: number, content = 'boom') =>
  ({ kind: 'error', seq, content, errorCode: 'x' }) as ChatEventEntry;
const row = (state: string, extra: Record<string, unknown> = {}) =>
  ({ chatId: 'c', chatStatus: { state, since: 0 }, ...extra }) as unknown as ChatRow;

const model = (tl: ChatEventEntry[], r: ChatRow = row('idle')) =>
  deriveTranscript(tl, r, undefined, new Map(), null);
const plan = (tl: ChatEventEntry[], r: ChatRow = row('idle')): PlanItem[] => {
  const m = model(tl, r);
  return planRows(m, newPlanState(), 0, tl.length, new Set());
};
const entries = (items: PlanItem[]) =>
  items.flatMap((i) => (i.kind === 'entry' ? [i.entry.seq] : []));

describe('deriveTranscript', () => {
  it('splits queued turns off the tail', () => {
    const tl = [
      msg(0, 'user'),
      msg(1, 'assistant'),
      msg(2, 'user', { queued: true, localId: 'q' }),
    ];
    expect(model(tl).queuedFrom).toBe(2);
  });

  it('shows thinking while running unless the last settled reply is streaming', () => {
    const streaming = [msg(0, 'user'), msg(1, 'assistant', { streaming: true })];
    expect(model(streaming, row('running')).showThinking).toBe(false);
    expect(model([msg(0, 'user')], row('running')).showThinking).toBe(true);
    expect(model([msg(0, 'user')], row('idle')).showThinking).toBe(false);
  });

  it('a queued turn does not mask a streaming reply above it', () => {
    const tl = [
      msg(0, 'user'),
      msg(1, 'assistant', { streaming: true }),
      msg(2, 'user', { queued: true, localId: 'q' }),
    ];
    expect(model(tl, row('running')).showThinking).toBe(false);
  });

  it('flags only a job chat’s first user turn', () => {
    const tl = [msg(3, 'user'), msg(4, 'user')];
    expect(model(tl, row('idle', { jobId: 'j' })).firstUserSeq).toBe(3);
    expect(model(tl).firstUserSeq).toBeUndefined();
  });

  it('hides the trailing errors while the limit card is up, but not older ones', () => {
    const tl = [error(0), msg(1, 'user'), error(2), error(3, 'other')];
    const limited = row('idle', { chatStatus: { state: 'idle', since: 0, limit: {} } });
    expect(model(tl, limited).limitTailStart).toBe(2);
    expect(model(tl).limitTailStart).toBe(4);
  });
});

describe('planRows', () => {
  it('draws a repeated error straight after itself once', () => {
    expect(entries(plan([error(0), error(1), error(2, 'different')]))).toEqual([0, 2]);
  });

  it('plain messages come out as entry rows in order', () => {
    expect(entries(plan([msg(0, 'user'), msg(1, 'assistant')]))).toEqual([0, 1]);
  });

  it('skips the voice hand-off answer rows', () => {
    const tl = [msg(0, 'user'), msg(1, 'assistant')];
    const items = planRows(model(tl), newPlanState(), 0, 2, new Set([1]));
    expect(entries(items)).toEqual([0]);
  });

  it('marks a snooze divider once across two passes', () => {
    const r = row('idle', { snoozeRecords: [{ startSeq: 0, startedAt: 1, endedAt: null }] });
    const tl = [
      msg(0, 'user'),
      msg(1, 'assistant'),
      msg(2, 'user', { queued: true, localId: 'q' }),
    ];
    const m = model(tl, r);
    const st = newPlanState();
    const live = planRows(m, st, 0, 2, new Set());
    const queued = planRows(m, st, 2, 3, new Set());
    const dividers = [...live, ...queued].filter((i) => i.kind === 'snoozeDivider');
    expect(dividers).toHaveLength(1);
  });
});
