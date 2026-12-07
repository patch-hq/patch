// The original message is sent again only when the provider's records show it never
// took it. A process that died with its host (a restart) may have been thinking
// about the prompt; sending it again would hand it over twice (spec/12 § Continue).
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
    emitState: () => undefined,
    announce: () => undefined,
    drawnSeqOf: () => undefined,
    restartPending: () => false,
    isDelegate: () => false,
    setInterruptedFact: () => undefined,
    currentSessionId: () => 's1',
    model: () => 'claude-opus-5',
    cannotContinue: (_chat, message) => failures.push(message),
    isUnattendedChild: () => false,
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

  it('cut off with the prompt possibly written: not delivered, the chat waits for Continue', async () => {
    const { owed, sent } = make();
    await owed.settle('c1', { ...input, cutOff: true });
    expect(sent).toEqual([]);
    expect(owed.isInterrupted('c1')).toBe(true);
  });

  it('Continue sends one visible message', async () => {
    const { owed, sent } = make();
    await owed.continue('c1');
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it('two Continues at once send one: the first takes the cut-off state, the second finds nothing owed', async () => {
    const { owed, sent } = make();
    await owed.settle('c1', { ...input, cutOff: true });
    expect(owed.isInterrupted('c1')).toBe(true);
    const results = await Promise.all([owed.continue('c1'), owed.continue('c1')]);
    expect(results).toEqual([true, false]);
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
    expect(owed.isInterrupted('c1')).toBe(false);
  });

  it('a turn the record never drew is delivered, whatever ended the last attempt', async () => {
    const { owed, sent } = make();
    await owed.settle('c1', { prompt: 'p', localId: 'L2' });
    expect(sent.map((r) => r.message)).toEqual(['p']);
  });
});
