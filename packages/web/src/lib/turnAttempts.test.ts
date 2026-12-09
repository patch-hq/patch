import { describe, expect, it } from 'vitest';
import type { ChatEventEntry } from '../stores/chatStore.js';
import { liveAttemptSelection } from './turnAttempts.js';

const user = (seq: number, attempts?: { seq: number; error?: string }[]): ChatEventEntry =>
  ({
    kind: 'message',
    role: 'user',
    seq,
    content: 'q',
    ...(attempts ? { attempts } : {}),
  }) as ChatEventEntry;
const reply = (seq: number): ChatEventEntry =>
  ({ kind: 'message', role: 'assistant', seq, content: 'a' }) as ChatEventEntry;

describe('liveAttemptSelection', () => {
  const sel = (idx: number, lastSeq: number) => new Map([[2, { idx, lastSeq }]]);

  it('keeps a page while the newest attempt is the one it was made against', () => {
    const tl = [user(2, [{ seq: 2 }, { seq: 7 }]), reply(3), reply(8)];
    expect(liveAttemptSelection(tl, sel(0, 7)).get(2)).toBe(0);
  });

  it('drops the page when the pending retry is echoed as a real attempt', () => {
    const pending = Number.MAX_SAFE_INTEGER;
    const before = [user(2, [{ seq: 2 }, { seq: pending }]), reply(3)];
    expect(liveAttemptSelection(before, sel(0, pending)).get(2)).toBe(0);
    const after = [user(2, [{ seq: 2 }, { seq: 7 }]), reply(3), reply(8)];
    expect(liveAttemptSelection(after, sel(0, pending)).has(2)).toBe(false);
  });

  it('drops the page when a further retry starts', () => {
    const tl = [user(2, [{ seq: 2 }, { seq: 7 }, { seq: 12 }]), reply(3), reply(8), reply(13)];
    expect(liveAttemptSelection(tl, sel(0, 7)).has(2)).toBe(false);
  });
});
