// Cards asked at once are answered in any order, so what waits can sit above ones already answered.

import { describe, expect, it } from 'vitest';
import { waitingCardAbove } from '../../src/index.js';
import type { ChatEventEntry } from '../../src/index.js';

const card = (seq: number, answered = false): ChatEventEntry =>
  ({
    key: `p${seq}`,
    seq,
    kind: 'permission',
    requestId: `r${seq}`,
    ...(answered ? { permissionResolved: 'approve' } : {}),
  }) as ChatEventEntry;
const waiting = { chatStatus: { state: 'waiting_for_user', since: 0 } } as const;

describe('waitingCardAbove', () => {
  it('is the oldest card still waiting, when later ones were answered or wait too', () => {
    expect(waitingCardAbove(waiting, [card(1, true), card(2), card(3, true)])).toBe(2);
    expect(waitingCardAbove(waiting, [card(1), card(2)])).toBe(1);
  });

  it('is nothing when the end of the transcript shows it, or the chat waits on nobody', () => {
    expect(waitingCardAbove(waiting, [card(1, true), card(2)])).toBeNull();
    expect(waitingCardAbove(waiting, [card(1, true)])).toBeNull();
    const running = { chatStatus: { state: 'running', since: 0 } } as const;
    expect(waitingCardAbove(running, [card(1), card(2, true)])).toBeNull();
    expect(waitingCardAbove(undefined, [card(1), card(2, true)])).toBeNull();
  });
});
