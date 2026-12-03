// The original message is sent again only when the provider is known to have refused
// it. A process that died with its host (a restart) may have been thinking
// about the prompt; sending it again would hand it over twice (spec/12 § Continue).
import { describe, expect, it } from 'vitest';
import { OwedTurns, type SendRequest } from '../src/owedTurn.js';

function make(received: boolean) {
  const sent: SendRequest[] = [];
  const failures: string[] = [];
  const owed = new OwedTurns({
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    send: (req) => {
      sent.push(req);
      return Promise.resolve();
    },
    persist: () => undefined,
    emitState: () => undefined,
    recordInterruption: () => undefined,
    setInterruptedFact: () => undefined,
    providerRecord: () => (received ? { received: true, sessionId: 's1' } : { received: false }),
    turnFinished: () => false,
    currentSessionId: () => 's1',
    model: () => 'claude-opus-5',
    cannotContinue: (_chat, message) => failures.push(message),
    isUnattendedChild: () => false,
  });
  return { owed, sent, failures };
}

const input = { prompt: 'the original', localId: 'L1', anchorSeq: 4 };

describe('settling an owed turn the record shows no output for', () => {
  it('not refused: the original is not sent again; one Continue is', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', input);
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it('refused by the provider: delivered once, under its entry', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', { ...input, refused: true });
    expect(sent.map((r) => [r.message, r.deliverDrawn])).toEqual([['the original', 4]]);
  });

  it('cut off with the prompt possibly written: not delivered, the chat waits for Continue', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', { ...input, cutOff: true });
    expect(sent).toEqual([]);
    expect(owed.isInterrupted('c1')).toBe(true);
  });

  it('Continue sends one visible message', async () => {
    const { owed, sent } = make(false);
    await owed.continue('c1');
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it('two Continues at once send one: the first takes the cut-off state, the second finds nothing owed', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', { ...input, cutOff: true });
    expect(owed.isInterrupted('c1')).toBe(true);
    const results = await Promise.all([owed.continue('c1'), owed.continue('c1')]);
    expect(results).toEqual([true, false]);
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
    expect(owed.isInterrupted('c1')).toBe(false);
  });

  it('a turn the record never drew is delivered, whatever ended the last attempt', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', { prompt: 'p', localId: 'L2' });
    expect(sent.map((r) => r.message)).toEqual(['p']);
  });
});
