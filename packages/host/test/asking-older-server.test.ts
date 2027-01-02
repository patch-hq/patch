// A server below protocol 36 asks with a card this host cannot answer: every way an answer reaches a tool says so and ran nothing.

import { describe, expect, it } from 'vitest';
import { accessIn, accessOf } from '../src/permission/asking.js';

const card = {
  actionId: 'chats.stop',
  area: 'other-chats',
  title: 'Stop a chat',
  details: [],
  canAlways: true,
};
const old = { error: 'approval_required', approvalId: 'a1', expiresAt: 1, card };

describe('an answer from a server that asks the old way', () => {
  it('is refused as server_too_old when relayed in a response event', () => {
    expect(() => accessOf({ sensitive: old })).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('is refused as server_too_old when it is a REST answer', () => {
    expect(() => accessIn({ status: 403, body: old })).toThrow(
      expect.objectContaining({ status: 409 }),
    );
  });

  it('leaves an answer of this server’s own, and a plain refusal, as they are', () => {
    expect(accessOf({})).toBeUndefined();
    const refusal = { error: 'approval_denied', message: 'no' };
    expect(accessOf({ access: refusal as never, sensitive: refusal })).toEqual(refusal);
  });
});
