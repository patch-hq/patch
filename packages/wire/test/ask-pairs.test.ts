// The pairs a server asks a host by (`ANSWER_TO`): a request is answered by a response frame, and is never
// something a host is sent through the inbox, where "sent" means "held" rather than "went".

import { describe, expect, it } from 'vitest';
import { ANSWER_TO, isInboxEvent, sentBy, type AskRequestType } from '../src/index.js';

const pairs = Object.entries(ANSWER_TO) as Array<
  [AskRequestType, (typeof ANSWER_TO)[AskRequestType]]
>;

describe('the pairs of ask and answer', () => {
  it('asks are live requests: none goes through the host inbox', () => {
    for (const [request] of pairs) expect(isInboxEvent({ type: request }), request).toBe(false);
  });

  it('are asked by the server and answered by a host', () => {
    for (const [request, answer] of pairs) {
      expect(sentBy('server', request), request).toBe(true);
      expect(sentBy('host', answer), answer).toBe(true);
    }
  });
});
