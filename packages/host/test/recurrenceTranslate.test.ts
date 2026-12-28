// spec/08 § Recurrence — the natural-language → RRULE translator.

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import { makeRecurrenceTranslator } from '../src/recurrenceTranslate.js';
import type { RunOnAccountWithCredit } from '../src/accounts/oneShots.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import type { OAuthCheckResult } from '../src/hostOptions.js';
import { answers } from './support/answers.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

const baseInput = {
  requestId: 'req-1',
  phrase: 'every 3rd Sunday between May and August',
  folder: '/home/patch',
};

/** Same stand-in as titleGen.test.ts's `runWith` — see there for the rationale. */
const runWith =
  (oauth: () => OAuthCheckResult): RunOnAccountWithCredit =>
  async (_label, run) => {
    let resolved: OAuthCheckResult;
    try {
      resolved = oauth();
    } catch {
      return null;
    }
    if (!resolved.ok) return null;
    return await run(resolved.accessToken);
  };

describe('makeRecurrenceTranslator', () => {
  const okOAuth = (): OAuthCheckResult => ({ ok: true, accessToken: 'tok-123' });

  it('uses the translate model, the daemon-home folder, OAuth token, and returns the rule', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(answers('FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYMONTH=5,6,7,8;BYHOUR=9;BYMINUTE=0'));
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model', 'failover-model'],
      sdkBackend: withSessions(sdk),
      runOnAccountWithCredit: runWith(okOAuth),
      logger: silent,
    });
    const rrule = await translate(baseInput);
    expect(rrule).toBe('FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYMONTH=5,6,7,8;BYHOUR=9;BYMINUTE=0');
    const opts = sdk.lastOptions();
    expect(opts?.model).toBe('set-model');
    expect(opts?.inferenceProfile).toBe('classifier');
    expect(opts?.permissionMode).toBe('bypassPermissions');
    expect(opts?.oauthAccessToken).toBe('tok-123');
    expect(opts?.cwd).toBe(baseInput.folder);
    expect(opts?.resumeSessionId).toBeUndefined();
    expect(opts?.prompt).toContain(baseInput.phrase);
  });

  it('resolves to null when the phrase cannot be said as a rule', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(answers(null));
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model', 'failover-model'],
      sdkBackend: withSessions(sdk),
      runOnAccountWithCredit: runWith(okOAuth),
      logger: silent,
    });
    expect(await translate({ ...baseInput, phrase: 'sometime, whenever' })).toBeNull();
  });

  it('rejects with the SDK error envelope rather than reporting an empty answer', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue([
      { type: 'assistant_delta', content: 'partial' },
      { type: 'error', errorMessage: 'model overloaded' },
    ]);
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model'],
      sdkBackend: withSessions(sdk),
      runOnAccountWithCredit: runWith(okOAuth),
      logger: silent,
    });
    await expect(translate(baseInput)).rejects.toThrow('model overloaded');
  });

  it('resolves to null (without calling the SDK) when OAuth resolution rejects', async () => {
    const sdk = createMockSdkBackend();
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model', 'failover-model'],
      sdkBackend: withSessions(sdk),
      runOnAccountWithCredit: runWith(() => {
        throw new Error('token store unavailable');
      }),
      logger: silent,
    });
    expect(await translate(baseInput)).toBeNull();
    expect(sdk.lastOptions()).toBeUndefined();
  });

  it('resolves to null when the OAuth gate reports not-ok', async () => {
    const sdk = createMockSdkBackend();
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model', 'failover-model'],
      sdkBackend: withSessions(sdk),
      runOnAccountWithCredit: runWith(() => ({ ok: false, reason: 'no-oauth-account' })),
      logger: silent,
    });
    expect(await translate(baseInput)).toBeNull();
    expect(sdk.lastOptions()).toBeUndefined();
  });

  it('resolves to null with no logger configured at all (optional-chaining paths)', async () => {
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model', 'failover-model'],
      sdkBackend: createMockSdkBackend(),
      runOnAccountWithCredit: runWith(() => ({ ok: false, reason: 'no-oauth-account' })),
    });
    await expect(translate(baseInput)).resolves.toBeNull();
  });

  it('rejects when the SDK run throws', async () => {
    const throwingBackend = {
      async *run(): AsyncGenerator<never> {
        throw new Error('sdk exploded');
      },
    };
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model', 'failover-model'],
      sdkBackend: withSessions(throwingBackend),
      runOnAccountWithCredit: runWith(okOAuth),
      logger: silent,
    });
    await expect(translate(baseInput)).rejects.toThrow('sdk exploded');
  });

  it('asks the host for a credential and names no account — a translation has none of its own', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(answers('FREQ=WEEKLY;BYDAY=SU;BYHOUR=9;BYMINUTE=0'));
    const resolveOAuth = vi.fn((): OAuthCheckResult => ({ ok: true, accessToken: 'tok' }));
    const translate = makeRecurrenceTranslator({
      smallJobModels: () => ['set-model', 'failover-model'],
      sdkBackend: withSessions(sdk),
      runOnAccountWithCredit: runWith(resolveOAuth),
      logger: silent,
    });
    const rrule = await translate(baseInput);
    expect(rrule).toBe('FREQ=WEEKLY;BYDAY=SU;BYHOUR=9;BYMINUTE=0');
    expect(resolveOAuth).toHaveBeenCalledWith();
  });

  it('aborts the in-flight SDK call once the timeout elapses', async () => {
    vi.useFakeTimers();
    try {
      const backend = {
        run(opts: { abortController: AbortController }): AsyncIterable<never> {
          return {
            [Symbol.asyncIterator]() {
              return {
                next: () =>
                  new Promise((resolve) => {
                    opts.abortController.signal.addEventListener('abort', () => {
                      resolve({ value: undefined, done: true });
                    });
                  }),
              };
            },
          };
        },
      };
      const translate = makeRecurrenceTranslator({
        smallJobModels: () => ['set-model'],
        sdkBackend: withSessions(backend),
        runOnAccountWithCredit: runWith(okOAuth),
        logger: silent,
      });
      const promise = translate(baseInput);
      const failed = expect(promise).rejects.toThrow('no answer within 20s');
      await vi.advanceTimersByTimeAsync(20_000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });
});
