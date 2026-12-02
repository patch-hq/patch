// Special-thread predicates (spec/06, spec/14, spec/15). `SPECIAL_THREAD_IDS`
// is the canonical id list; `isReservedSpecialThread` gates the
// "Delete chat" affordance for the Manager. Shared by server,
// host, and mobile so the rule can't diverge per surface.

import { describe, it, expect } from 'vitest';
import {
  SPECIAL_THREAD_IDS,
  RESERVED_SPECIAL_THREAD_IDS,
  isReservedSpecialThread,
} from '../src/index.js';

describe('isReservedSpecialThread', () => {
  it('is true for the Manager', () => {
    expect(isReservedSpecialThread(SPECIAL_THREAD_IDS.manager)).toBe(true);
  });

  it('is false for a normal user-created chat', () => {
    expect(isReservedSpecialThread('chat_abc123')).toBe(false);
    expect(isReservedSpecialThread('')).toBe(false);
  });

  it('is false for the retired Speakers thread, so a leftover one can be archived', () => {
    expect(isReservedSpecialThread('thread_speakers')).toBe(false);
  });

  it('is false for the retired Telegram thread, so a leftover one can be archived', () => {
    expect(isReservedSpecialThread('thread_telegram')).toBe(false);
  });

  it('matches the RESERVED_SPECIAL_THREAD_IDS set contents', () => {
    expect(RESERVED_SPECIAL_THREAD_IDS.has(SPECIAL_THREAD_IDS.manager)).toBe(true);
    expect(RESERVED_SPECIAL_THREAD_IDS.has('chat_abc123')).toBe(false);
  });
});
