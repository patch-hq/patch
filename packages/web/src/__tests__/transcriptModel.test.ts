import { describe, expect, it } from 'vitest';
import { rowsOf, rowsStateOf } from '@patch/wire/rows';
import { deriveTranscript, rowsFrom } from '../chat/derive/transcriptModel.js';
import type { ChatEventEntry } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

const msg = (seq: number, role: 'user' | 'assistant', extra: Partial<ChatEventEntry> = {}) =>
  ({ kind: 'message', seq, role, content: `m${seq}`, ...extra }) as ChatEventEntry;
const error = (seq: number, content = 'boom') =>
  ({ kind: 'error', seq, content, errorCode: 'x' }) as ChatEventEntry;
const row = (state: string, extra: Record<string, unknown> = {}) =>
  ({ chatId: 'c', chatStatus: { state, since: 0 }, ...extra }) as unknown as ChatRow;

const model = (tl: ChatEventEntry[], r: ChatRow = row('idle')) =>
  deriveTranscript(tl, r, rowsOf(rowsStateOf(tl)), new Map(), null);
const seqs = (rows: ReturnType<typeof model>['live']) =>
  rows.flatMap((r) => (r.kind === 'entry' ? [r.entry.seq] : []));

const contents = (rows: ReturnType<typeof model>['live']) =>
  rows.flatMap((r) => (r.kind === 'entry' ? [r.entry.content] : []));

describe('deriveTranscript', () => {
  it('splits queued turns off the tail', () => {
    const tl = [
      msg(0, 'user'),
      msg(1, 'assistant'),
      msg(2, 'user', { queued: true, localId: 'q' }),
    ];
    const m = model(tl);
    expect(seqs(m.live)).toEqual([0, 1]);
    expect(m.queued).toHaveLength(1);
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
    expect(model(tl, limited).limitTail.size).toBe(2);
    expect(model(tl).limitTail.size).toBe(0);
  });
});

describe('rowsFrom', () => {
  it('drops the rows before the window and keeps the queue', () => {
    const tl = [
      msg(0, 'user'),
      msg(1, 'assistant'),
      msg(2, 'user'),
      msg(3, 'user', { queued: true, localId: 'q' }),
    ];
    const rows = rowsOf(rowsStateOf(tl));
    const placed = rowsStateOf(tl);
    expect(contents(rowsFrom(rows, placed, 0))).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(contents(rowsFrom(rows, placed, 2))).toEqual(['m2', 'm3']);
  });
});
