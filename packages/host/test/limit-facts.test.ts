// The provider states its limit in STRUCTURED form; Patch used to re-read it out
// of the sentence. `limitFactsOf` pulls the fields, and `TurnFailedError`
// carries them through the error boundary where they were previously dropped.
//
// The fixture is a real message, copied from
// ~/.claude/projects/<folder>/b7f4684a-….jsonl — the 7 Sep app-update run that
// died on a spend limit and left its Todoist task untouched for four days.

import { describe, it, expect } from 'vitest';
import {
  createLimitEventMemory,
  limitFactsOf,
  mergeRejectedLimit,
  rejectedLimitOfEvent,
  TurnFailedError,
} from '../src/providers/claude/limits.js';
import { translateSdkMessage } from '../src/providers/claude/translate.js';
import { codexLimitOf } from '../src/codexTranslate.js';
import { isAccountExhausted } from '../src/accounts/refusal.js';

/** The shape Claude Code actually emits, trimmed to the fields that matter. */
const SPEND_LIMIT_MESSAGE = {
  type: 'assistant',
  message: {
    model: '<synthetic>',
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: "You've hit your monthly spend limit · raise it at claude.ai/settings/usage · your session limit resets 6pm (UTC)",
      },
    ],
    usage: { input_tokens: 0, output_tokens: 0 },
  },
  quotaLimits: {
    status: 'rejected',
    resetsAt: 1788804000,
    unifiedRateLimitFallbackAvailable: false,
    rateLimitType: 'five_hour',
    overageStatus: 'rejected',
  },
  error: 'rate_limit',
  isApiErrorMessage: true,
  apiErrorStatus: 429,
  session_id: 'b7f4684a-84b7-4b45-a91a-31322dbba45c',
};

describe('limitFactsOf', () => {
  it('reads the limit off the message instead of out of its prose', () => {
    expect(limitFactsOf(SPEND_LIMIT_MESSAGE)).toEqual({
      kind: 'rate_limit',
      status: 'rejected',
      rateLimitType: 'five_hour',
      // 1788804000s = 2026-09-07T18:00Z — the "6pm (UTC)" the text states,
      // exact and needing no interpretation.
      resetsAt: 1788804000_000,
    });
  });

  it('normalises seconds to the milliseconds everything else uses', () => {
    // Getting this wrong parks the turn either in the year 58000 or instantly,
    // and both look like the retry ladder being broken.
    const secs = limitFactsOf({ quotaLimits: { resetsAt: 1788804000 } })?.resetsAt;
    const ms = limitFactsOf({ quotaLimits: { resetsAt: 1788804000_000 } })?.resetsAt;
    expect(secs).toBe(1788804000_000);
    expect(ms).toBe(1788804000_000);
  });

  it('says nothing rather than guessing when the message states no limit', () => {
    expect(limitFactsOf({ type: 'assistant', message: { content: [] } })).toBeUndefined();
    expect(limitFactsOf(null)).toBeUndefined();
    expect(limitFactsOf('a string')).toBeUndefined();
  });

  it('carries a typed error kind even with no quota block', () => {
    expect(limitFactsOf({ error: 'billing_error' })).toEqual({ kind: 'billing_error' });
  });

  it('ignores quota fields of the wrong type rather than passing junk on', () => {
    expect(limitFactsOf({ quotaLimits: { status: 7, resetsAt: 'soon' } })).toBeUndefined();
  });
});

// One provider-generic "account out of credit" signal: each backend maps its own typed data into
// LimitFacts, and the failure carries it.
const rejectedEvent = {
  type: 'rate_limit_event',
  rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1788804000 },
};
const failingAssistant = {
  type: 'assistant',
  error: 'rate_limit',
  message: { content: [{ type: 'text', text: "You've hit your session limit" }] },
};

describe('rate_limit_event attached to the failing turn', () => {
  it('reads only a rejected event, resetsAt normalised to ms', () => {
    expect(rejectedLimitOfEvent(rejectedEvent)).toEqual({
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: 1788804000_000,
    });
    expect(
      rejectedLimitOfEvent({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' },
      }),
    ).toBeUndefined();
  });

  it('the failure carries the earlier event, so the failure is exhausted without any phrase', () => {
    const mem = createLimitEventMemory();
    mem.note(rejectedEvent);
    let thrown: unknown;
    try {
      mem.assertNotAnError(failingAssistant);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(TurnFailedError);
    const limit = (thrown as TurnFailedError).limit;
    expect(limit).toMatchObject({
      kind: 'rate_limit',
      status: 'rejected',
      rateLimitType: 'five_hour',
    });
    // wording the phrase list has never heard of
    expect(isAccountExhausted(limit)).toBe(true);
  });

  it('ignores a rejected event for a different window than the failure names', () => {
    // 28 Oct: "session limit · resets 7pm" arrived after a rejected seven_day
    // event; the weekly reset (a Tuesday) was shown as when the account returns.
    const mem = createLimitEventMemory();
    mem.note({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1788804000 },
    });
    let thrown: unknown;
    try {
      mem.assertNotAnError({
        type: 'assistant',
        error: 'rate_limit',
        message: {
          content: [
            { type: 'text', text: "You've hit your session limit · resets 7pm (Europe/London)" },
          ],
        },
      });
    } catch (e) {
      thrown = e;
    }
    const limit = (thrown as TurnFailedError).limit;
    expect(limit?.resetsAt).toBeUndefined();
    expect(limit?.status).toBeUndefined();
    expect(isAccountExhausted(limit)).toBe(false);
  });

  it('does not override a status the failure itself states', () => {
    expect(mergeRejectedLimit({ status: 'allowed' }, { status: 'rejected' })?.status).toBe(
      'allowed',
    );
  });
});

describe('codex mapping', () => {
  it('maps its typed usage-limit code to the shared signal', () => {
    const limit = codexLimitOf({ message: 'x', codexErrorInfo: 'usageLimitExceeded' });
    expect(limit).toEqual({ kind: 'usage_limit_exceeded', status: 'rejected' });
    expect(isAccountExhausted(limit)).toBe(true);
    expect(codexLimitOf({ message: 'boom' })).toBeUndefined();
  });
});

const resetEvent = (resetsAt: number) => ({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt },
});

// The SDK's `rate_limit_event` carries `resetsAt` in unix seconds; the in-turn window once showed
// "resets Thu 01 Jan 1970" for want of the conversion.
describe('rate_limit_event resetsAt', () => {
  it('turns unix seconds into ms-epoch', () => {
    const [env] = translateSdkMessage(resetEvent(1_800_000_000));
    expect(env?.rateLimit?.window.resetsAt).toBe(1_800_000_000_000);
  });

  it('leaves a value already in ms alone', () => {
    const [env] = translateSdkMessage(resetEvent(1_800_000_000_000));
    expect(env?.rateLimit?.window.resetsAt).toBe(1_800_000_000_000);
  });

  it('states no reset when the event gave none', () => {
    const [env] = translateSdkMessage({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day' },
    });
    expect(env?.rateLimit?.window).not.toHaveProperty('resetsAt');
  });
});
