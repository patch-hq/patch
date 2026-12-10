// The original message is sent again only when the provider's records show it never
// took it; otherwise only Continue carries the turn on (spec/12 § Continue).
import { describe, expect, it } from 'vitest';
import { RecoveryOwner, type SendRequest } from '../src/chat/recovery.js';

function make() {
  const sent: SendRequest[] = [];
  const failures: string[] = [];
  const owed = new RecoveryOwner({
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    send: (req) => {
      sent.push(req);
      return Promise.resolve();
    },
    persist: () => undefined,
    restartPending: () => false,
    currentSessionId: () => 's1',
    model: () => 'claude-opus-5',
    cannotContinue: (_chat, message) => failures.push(message),
  });
  return { owed, sent, failures };
}

const input = { prompt: 'the original', localId: 'L1', anchorSeq: 4 };

describe('settling an owed turn', () => {
  it('the provider took it: the original is not sent again; one Continue is', async () => {
    const { owed, sent } = make();
    await owed.settle('c1', { ...input, taken: true });
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it('the provider never took it: delivered once, under its entry', async () => {
    const { owed, sent } = make();
    await owed.settle('c1', input);
    expect(sent.map((r) => [r.message, r.deliverDrawn])).toEqual([['the original', 4]]);
  });

  it('Continue sends one visible message', async () => {
    const { owed, sent } = make();
    await owed.continue('c1');
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it('two Continues at once send one: the second finds the first still sending', async () => {
    const { owed, sent } = make();
    const results = await Promise.all([owed.continue('c1'), owed.continue('c1')]);
    expect(results).toEqual([true, false]);
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it('a turn the record never drew is delivered, whatever ended the last attempt', async () => {
    const { owed, sent } = make();
    await owed.settle('c1', { prompt: 'p', localId: 'L2' });
    expect(sent.map((r) => r.message)).toEqual(['p']);
  });
});
