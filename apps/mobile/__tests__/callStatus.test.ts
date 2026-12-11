// lib/callStatus.ts — the wording every call surface shares (spec/15 § Voice
// states): the m:ss clock and the chat name a call shows.

import { describe, it, expect } from 'vitest';
import { callChatName, formatElapsed } from '../src/lib/callStatus';

describe('formatElapsed', () => {
  it('reads m:ss', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(5_400)).toBe('0:05');
    expect(formatElapsed(83_000)).toBe('1:23');
    expect(formatElapsed(3_600_000)).toBe('60:00');
  });

  it('never goes negative on a skewed clock', () => {
    expect(formatElapsed(-4_000)).toBe('0:00');
  });
});

describe('callChatName', () => {
  it('names the special thread', () => {
    expect(callChatName('thread_manager', undefined)).toBe('Manager');
  });

  it('uses the chat title, or "Chat" before the row is known', () => {
    expect(callChatName('c1', { chatId: 'c1', name: 'Garden plan', folder: '/x' })).toBe(
      'Garden plan',
    );
    expect(callChatName('c1', { chatId: 'c1', name: null, folder: '/x' })).toBe('New chat');
    expect(callChatName('c1', undefined)).toBe('Chat');
  });
});
