// A push for a decision card carries the card, so a tap opens that very card (spec/09 § `patch_decide`).

import { describe, expect, it } from 'vitest';
import type { NotifyEvent } from '@patch/wire';
import { pushPayload } from '../src/notifications/policy.js';

const ask: NotifyEvent = {
  type: 'notify',
  chatId: 'c1',
  kind: 'ask',
  priority: 'normal',
  message: 'Chat needs you: Merge it?',
};

describe('a push for a card', () => {
  it('names the chat and the card in its data', () => {
    expect(pushPayload({ ...ask, cardId: 'k1' }).data).toMatchObject({
      chatId: 'c1',
      kind: 'ask',
      cardId: 'k1',
    });
  });

  it('names no card when the ask is not one', () => {
    expect(pushPayload(ask).data).not.toHaveProperty('cardId');
  });
});
