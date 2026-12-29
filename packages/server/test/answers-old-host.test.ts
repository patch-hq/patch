// A message that answers a decision card is settled by a host of protocol 29 or later. An older host would drop
// `answers` and send the words as a plain message with the card still open, so it is never handed one: the
// sender is told, and gets its words back (spec/09 § `patch_decide`).

import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { WebSocket } from 'ws';
import { DECISION_ANSWERS_PROTOCOL, type WireEvent } from '@patch/wire';
import { HostInbox } from '../src/host-inbox.js';
import { EPOCH, newLink } from './host-link-fixture.js';

const silent = pino({ level: 'silent' });

const answer: WireEvent = {
  type: 'chat.input',
  chatId: 'c1',
  message: 'because',
  localId: 'l1',
  answers: { decisionId: 'k1', picks: ['A'] },
};

/** What a host on `protocol` is handed, and what the server says of it. */
async function handed(protocol: number, event: WireEvent) {
  const got: WireEvent[] = [];
  const said: WireEvent[] = [];
  const link = newLink({ inbox: new HostInbox({ logger: silent }) });
  const socket = {
    OPEN: 1,
    readyState: 1,
    send: (text: string) => got.push((JSON.parse(text) as { event: WireEvent }).event),
    on: () => socket,
    once: () => socket,
    close: () => undefined,
    terminate: () => undefined,
    ping: () => undefined,
  };
  link.attach(socket as unknown as WebSocket, 'd1', { ...EPOCH, protocol });
  got.length = 0;
  link.onEvent((e) => void said.push(e));
  link.sendTo('d1', '_server', event);
  await new Promise((resolve) => setImmediate(resolve));
  link.close();
  return { got, said };
}

describe('an answer to a card, sent to a host', () => {
  it('reaches a host that settles it', async () => {
    expect((await handed(DECISION_ANSWERS_PROTOCOL, answer)).got).toEqual([answer]);
  });

  it('is withheld from an older one, which is told apart from a plain message by the refusal naming it', async () => {
    const old = await handed(DECISION_ANSWERS_PROTOCOL - 1, answer);
    expect(old.got).toEqual([{ type: 'chat.report_seen_request', chatId: 'withheld' }]);
    expect(old.said).toContainEqual(
      expect.objectContaining({
        type: 'chat.error',
        chatId: 'c1',
        rejectedLocalId: 'l1',
        error: expect.objectContaining({
          code: 'capability_unsupported',
          message: expect.stringContaining('needs to update'),
        }),
      }),
    );
  });

  it('does not hold back a plain message from an older host', async () => {
    const plain = { ...answer, answers: undefined } as WireEvent;
    expect((await handed(DECISION_ANSWERS_PROTOCOL - 1, plain)).got).toEqual([plain]);
  });
});
