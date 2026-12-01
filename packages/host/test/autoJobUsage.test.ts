// What the host's own AI jobs have used (spec/02 § Automatic AI jobs): every run
// is logged, and the totals say runs, failures, tokens and dollars per billing.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutoJobLog, meteredBackend, billingOf } from '../src/autoJobUsage.js';
import { createMockSdkBackend, resultUsage } from '../src/sdkBackend.js';
import { createVoiceLedger } from '../src/audio/voiceLedger.js';

const NOW = Date.UTC(2026, 11, 1, 12);
const tmp = (): string => join(mkdtempSync(join(tmpdir(), 'patch-ajl-')), 'log.jsonl');

const runOf = (backend: ReturnType<typeof createMockSdkBackend>, opts: object = {}) =>
  backend.run({
    prompt: 'p',
    oauthAccessToken: 'sk-ant-oat01-token',
    cwd: '/tmp',
    abortController: new AbortController(),
    ...opts,
  } as never);

async function drain(it: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of it) void _;
}

describe('resultUsage', () => {
  it('adds fresh, cached and output tokens and carries the cost', () => {
    expect(
      resultUsage({
        type: 'result',
        total_cost_usd: 0.02,
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 100,
          output_tokens: 7,
        },
      }),
    ).toEqual({ tokens: 122, costUsd: 0.02 });
  });
  it('is nothing for a message that is not a result or has no usage', () => {
    expect(resultUsage({ type: 'assistant', usage: { input_tokens: 1 } })).toBeUndefined();
    expect(resultUsage({ type: 'result' })).toBeUndefined();
  });
});

describe('billingOf', () => {
  it('a signed-in token is a subscription; keys, Bedrock and endpoints are metered', () => {
    expect(billingOf({ oauthAccessToken: 'sk-ant-oat01-x' })).toBe('subscription');
    expect(billingOf({ oauthAccessToken: 'sk-ant-api03-x' })).toBe('api');
    expect(
      billingOf({
        oauthAccessToken: '',
        bedrock: { accountId: 'b' } as never,
      }),
    ).toBe('api');
    expect(billingOf({ oauthAccessToken: 'x', modelEndpoint: { baseUrl: 'http://e' } })).toBe(
      'api',
    );
  });
});

describe('the auto job log', () => {
  it('totals runs, failures, tokens and dollars per job and billing, this month and in all', () => {
    const log = createAutoJobLog(tmp());
    const base = { job: 'title', model: 'm' } as const;
    log.record({ ...base, at: NOW, billing: 'subscription', ok: true, tokens: 100, usd: null });
    log.record({ ...base, at: NOW, billing: 'subscription', ok: false, tokens: 0, usd: null });
    log.record({
      ...base,
      at: NOW - 40 * 86_400_000,
      billing: 'api',
      ok: true,
      tokens: 50,
      usd: 0.5,
    });
    const rows = log.rows(NOW);
    const sub = rows.find((r) => r.billing === 'subscription')!;
    expect(sub).toMatchObject({
      monthRuns: 2,
      allRuns: 2,
      monthFailed: 1,
      monthTokens: 100,
      monthUsd: null,
    });
    const api = rows.find((r) => r.billing === 'api')!;
    expect(api).toMatchObject({
      monthRuns: 0,
      allRuns: 1,
      allTokens: 50,
      allUsd: 0.5,
      monthUsd: 0,
    });
  });

  it('reads back what an earlier run wrote, and refuses a corrupt log', () => {
    const path = tmp();
    createAutoJobLog(path).record({
      at: NOW,
      job: 'goalCheck',
      billing: 'api',
      ok: true,
      tokens: 9,
      usd: 0.01,
    });
    expect(createAutoJobLog(path).rows(NOW)[0]).toMatchObject({ job: 'goalCheck', allRuns: 1 });
    writeFileSync(path, readFileSync(path, 'utf8') + 'not json\n');
    expect(() => createAutoJobLog(path)).toThrow();
  });
});

describe('meteredBackend', () => {
  it('logs a run with the tokens its result reported, as the job it was made for', async () => {
    const sdk = createMockSdkBackend();
    const log = createAutoJobLog(tmp());
    sdk.enqueue([
      { type: 'assistant', content: 'x' },
      {
        type: 'result',
        raw: { type: 'result', usage: { input_tokens: 3, output_tokens: 4 }, total_cost_usd: 0.1 },
      },
    ]);
    await drain(
      runOf(
        meteredBackend(sdk, 'toolRunLabels', log, () => NOW),
        { model: 'haiku' },
      ),
    );
    expect(log.rows(NOW)).toEqual([
      expect.objectContaining({
        job: 'toolRunLabels',
        billing: 'subscription',
        allRuns: 1,
        allTokens: 7,
        allUsd: null,
      }),
    ]);
  });

  it('logs a metered run in dollars, and a run that throws as failed, and still throws', async () => {
    const sdk = createMockSdkBackend();
    const log = createAutoJobLog(tmp());
    sdk.enqueue([
      {
        type: 'result',
        raw: { type: 'result', usage: { output_tokens: 2 }, total_cost_usd: 0.25 },
      },
    ]);
    await drain(
      runOf(
        meteredBackend(sdk, 'goalCheck', log, () => NOW),
        { oauthAccessToken: 'sk-ant-api03-k' },
      ),
    );
    const failing = {
      run: () =>
        (async function* () {
          yield* [];
          throw new Error('boom');
        })(),
    };
    await expect(
      drain(runOf(meteredBackend(failing as never, 'goalCheck', log, () => NOW) as never)),
    ).rejects.toThrow('boom');
    const rows = log.rows(NOW);
    expect(rows.find((r) => r.billing === 'api')).toMatchObject({ allRuns: 1, allUsd: 0.25 });
    expect(rows.find((r) => r.billing === 'subscription')).toMatchObject({
      allRuns: 1,
      allFailed: 1,
    });
  });
});

describe('paid speech row', () => {
  it('counts the speech the host synthesised as characters and dollars', () => {
    const ledger = createVoiceLedger(tmp());
    expect(ledger.speechRows(NOW)).toEqual([]);
    ledger.recordSpeech({
      kind: 'tts',
      provider: 'openai',
      model: 'm',
      characters: 120,
      at: NOW,
      usd: 0.002,
    });
    expect(ledger.speechRows(NOW)[0]).toMatchObject({
      job: 'paidSpeech',
      billing: 'api',
      monthRuns: 1,
      monthTokens: 120,
      monthUsd: 0.002,
    });
  });
});
