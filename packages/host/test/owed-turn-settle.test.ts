// The original message is sent again only when the provider is known to have refused
// it. A process that died with its host (a restart) may have been thinking
// about the prompt; sending it again would hand it over twice (spec/12 § Continue).
import { describe, expect, it } from 'vitest';
import { OwedTurns, type OwedCause, type SendRequest } from '../src/owedTurn.js';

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
    currentSessionId: () => 's1',
    model: () => 'claude-opus-5',
    cannotContinue: (_chat, message) => failures.push(message),
    lastTurnFailed: () => false,
    isUnattendedChild: () => false,
  });
  return { owed, sent, failures };
}

const input = { prompt: 'the original', localId: 'L1', anchorSeq: 4 };

describe('settling an owed turn the record shows no output for', () => {
  it('restart: the original is not sent again; one Continue is', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', 'restart', input);
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it('abort: not a refusal, so the original is not sent again; one Continue is', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', 'abort', input);
    expect(sent.map((r) => r.message)).toEqual(['Continue']);
  });

  it.each<OwedCause>(['error', 'limit', 'failover', 'credit'])(
    '%s: the provider refused it, so it is delivered once, under its entry',
    async (cause) => {
      const { owed, sent } = make(false);
      await owed.settle('c1', cause, { ...input, refused: true });
      expect(sent.map((r) => [r.message, r.deliverDrawn])).toEqual([['the original', 4]]);
    },
  );

  it('sleep: delivered again only when the runner proves the prompt was never written', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', 'sleep', { ...input, refused: true });
    expect(sent.map((r) => [r.message, r.deliverDrawn])).toEqual([['the original', 4]]);
  });

  it('sleep with the prompt possibly written: not delivered, the chat waits for Continue', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', 'sleep', { ...input, cutOff: true });
    expect(sent).toEqual([]);
    expect(owed.isInterrupted('c1')).toBe(true);
  });

  it('a restart that finds the turn parked after a refusal delivers it once', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', 'restart', { ...input, refused: true });
    expect(sent.map((r) => [r.message, r.deliverDrawn])).toEqual([['the original', 4]]);
  });

  it('a turn the record never drew is delivered, whatever ended the last attempt', async () => {
    const { owed, sent } = make(false);
    await owed.settle('c1', 'restart', { prompt: 'p', localId: 'L2' });
    expect(sent.map((r) => r.message)).toEqual(['p']);
  });
});
