// Cards asked at once are answered in any order, so what waits can sit above ones already answered.

import { describe, expect, it } from 'vitest';
import { waitingCards } from '../../src/index.js';
import type { ChatEventEntry } from '../../src/index.js';

const card = (seq: number, answered = false): ChatEventEntry =>
  ({
    key: `p${seq}`,
    seq,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: `r${seq}`,
    ...(answered ? { permissionResolved: 'approve' } : {}),
  }) as ChatEventEntry;
const waiting = { chatStatus: { state: 'waiting_for_user', since: 0 } } as const;

describe('waitingCards', () => {
  it('are the cards still waiting, oldest first, when later ones were answered or wait too', () => {
    expect(waitingCards(waiting, [card(1, true), card(2), card(3, true)])).toEqual({
      seqs: [2],
      last: false,
    });
    expect(waitingCards(waiting, [card(1), card(2)])).toEqual({ seqs: [1, 2], last: false });
  });

  it('says when the end of the transcript shows it', () => {
    expect(waitingCards(waiting, [card(1, true), card(2)])).toEqual({ seqs: [2], last: true });
  });

  it('leaves a request to the dock: only a question is a card in the transcript', () => {
    const request = {
      key: 'p9',
      seq: 9,
      kind: 'permission',
      tool: 'Bash',
      requestId: 'r9',
    } as ChatEventEntry;
    expect(waitingCards(waiting, [request])).toBeNull();
    expect(waitingCards(waiting, [card(1), request])).toEqual({ seqs: [1], last: false });
  });

  it('is nothing when all are answered, or the chat waits on nobody', () => {
    expect(waitingCards(waiting, [card(1, true)])).toBeNull();
    const running = { chatStatus: { state: 'running', since: 0 } } as const;
    expect(waitingCards(running, [card(1), card(2, true)])).toBeNull();
    expect(waitingCards(undefined, [card(1), card(2, true)])).toBeNull();
  });
});
