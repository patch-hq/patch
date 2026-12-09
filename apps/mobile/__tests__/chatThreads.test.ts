// spec/04 § Provider switches — the Chats tab lists a thread of linked chats
// once, as its newest chat.

import { describe, it, expect } from 'vitest';
import { isContinued } from '../src/lib/chatThreads';

describe('isContinued', () => {
  it('is true for every chat of a thread but the newest', () => {
    const rows = {
      a: { status: 'active', continuedIn: 'b' },
      b: { status: 'active', continuedFrom: 'a', continuedIn: 'c' },
      c: { status: 'archived', continuedFrom: 'b' },
      x: { status: 'active' },
    };
    expect(
      Object.entries(rows)
        .filter(([, r]) => !isContinued(r, rows))
        .map(([id]) => id),
    ).toEqual(['c', 'x']);
  });

  it('is false for an earlier chat whose continuation is deleted or not known here', () => {
    const rows = {
      a: { status: 'active', continuedIn: 'b' },
      b: { status: 'deleted', continuedFrom: 'a' },
      c: { status: 'active', continuedIn: 'gone' },
    };
    expect(Object.values(rows).some((r) => isContinued(r, rows))).toBe(false);
  });
});
