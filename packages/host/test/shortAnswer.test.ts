import { describe, expect, it } from 'vitest';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import type { SdkEnvelope } from '../src/sdkBackend.js';
import { shortAnswer } from '../src/shortAnswer.js';
import { answers } from './support/answers.js';
import { withSessions } from './support/sessions.js';

function ask(said: SdkEnvelope[]) {
  const sdk = createMockSdkBackend();
  sdk.enqueue(said);
  const reply = shortAnswer({
    what: 'chat title',
    maxLength: 20,
    sdkBackend: withSessions(sdk),
    prompt: 'Name it',
    cwd: '/work',
    model: 'm',
    accessToken: 'tok',
    timeoutMs: 1000,
  });
  return { sdk, reply };
}

describe('shortAnswer', () => {
  it('asks for one field of a fixed shape and returns what is in it', async () => {
    const { sdk, reply } = ask(answers('  Photo triage '));
    expect(await reply).toBe('Photo triage');
    expect(sdk.lastOptions()).toMatchObject({
      inferenceProfile: 'classifier',
      answerSchema: { required: ['answer'], additionalProperties: false },
    });
  });

  it('returns null when the model has no answer', async () => {
    expect(await ask(answers(null)).reply).toBeNull();
    expect(await ask(answers('  ')).reply).toBeNull();
  });

  it('never takes what the model says around the field for the answer', async () => {
    const chatter: SdkEnvelope = { type: 'assistant', content: "I'll help you triage photos." };
    expect(await ask([chatter, ...answers('Photo triage')]).reply).toBe('Photo triage');
    await expect(ask([chatter, { type: 'result', sessionId: 's' }]).reply).rejects.toThrow(
      'chat title: the model did not fill in the answer field',
    );
  });

  it('refuses an answer that does not fit instead of trimming it', async () => {
    await expect(ask(answers('A'.repeat(21))).reply).rejects.toThrow('at most 20 characters');
    await expect(ask(answers('One\nTwo')).reply).rejects.toThrow('not one line');
  });

  it("throws a backend failure with the provider's own words", async () => {
    await expect(ask([{ type: 'error', errorMessage: 'overloaded' }]).reply).rejects.toThrow(
      'overloaded',
    );
  });
});
