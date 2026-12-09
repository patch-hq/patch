// Pins the pure helpers the chat-screen refactor moves between files. Only the
// two import lines change when they move.
import { describe, it, expect } from 'vitest';
import {
  formatMessageTime,
  midTurnPositionLabel,
  retriedLabel,
} from '../chat/timeline/messageParts.js';
import { turnStartOf } from '@patch/wire';
import { accountSwitchLine } from '../lib/usage.js';
import type { ChatEventEntry } from '../stores/chatStore.js';

const NOW = new Date(2026, 11, 6, 15, 30).getTime();
const at = (d: number, h: number, m: number): number => new Date(2026, 11, d, h, m).getTime();

const msg = (p: Partial<ChatEventEntry> & { seq: number }): ChatEventEntry =>
  ({ kind: 'message', role: 'user', content: 'x', ...p }) as ChatEventEntry;

describe('chat screen helpers', () => {
  it.each([
    [1, 'Retried once'],
    [2, 'Retried twice'],
    [3, 'Retried 3 times'],
    [10, 'Retried 10 times'],
  ])('retriedLabel(%s)', (n, label) => {
    expect(retriedLabel(n)).toBe(label);
  });

  it.each([
    [undefined, 'at the start'],
    [0, 'at the start'],
    [1, 'after step 1'],
    [7, 'after step 7'],
  ])('midTurnPositionLabel(%s)', (step, label) => {
    expect(midTurnPositionLabel(step)).toBe(label);
  });

  it('formatMessageTime: clock today, date and clock on another day', () => {
    expect(formatMessageTime(at(6, 9, 5), NOW)).toBe('09:05');
    expect(formatMessageTime(at(5, 9, 5), NOW)).toBe('5 Dec 09:05');
  });

  describe('turnStartOf', () => {
    it.each([
      ['no timeline', undefined, undefined],
      ['empty timeline', [], undefined],
      ['only assistant messages', [msg({ seq: 1, role: 'assistant' })], undefined],
      ['latest user message', [msg({ seq: 1, messageAt: 10 }), msg({ seq: 3, messageAt: 30 })], 30],
      [
        'skips a queued user message',
        [msg({ seq: 1, messageAt: 10 }), msg({ seq: 2, messageAt: 20, queued: true })],
        10,
      ],
      ['reads messageAt', [msg({ seq: 1, messageAt: 5 })], 5],
    ] as const)('%s', (_name, timeline, expected) => {
      expect(turnStartOf(timeline as ChatEventEntry[] | undefined)).toBe(expected);
    });
  });

  it('accountSwitchLine: with and without a return time', () => {
    expect(accountSwitchLine({ from: 'a', to: 'b' })).toBe(
      'Switched from a to b — a is out of credit',
    );
    const until = at(6, 18, 0);
    expect(accountSwitchLine({ from: 'a', to: 'b', until })).toMatch(
      /^Switched from a to b — a is out until \d/,
    );
  });
});
