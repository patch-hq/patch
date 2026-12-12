// spec/10 § Backend credentials — Claude on Amazon Bedrock: a run on a Bedrock
// account points Claude Code at Bedrock with the account's AWS profile, and
// nothing of the host's own credentials can reach it. Every run reports what it
// cost (spec/10 § Spending caps). No real AWS, no real Anthropic: the SDK is a
// spy and the backend under spend is the mock.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SdkEnvelope } from '../src/sdkBackend.js';

const queryCalls: Array<{ prompt: unknown; options: Record<string, unknown> }> = [];
let nextMessages: unknown[] = [{ type: 'result', subtype: 'success' }];

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query(args: { prompt: unknown; options: Record<string, unknown> }) {
    queryCalls.push(args);
    const messages = nextMessages;
    return (async function* () {
      for (const m of messages) yield m;
    })();
  },
}));

const bedrock = {
  accountId: 'b1',
  awsProfile: 'work',
  awsRegion: 'eu-west-2',
  regionPrefix: 'eu' as const,
};

const HOST_SECRETS = {
  CLAUDE_CODE_OAUTH_TOKEN: 'host-oauth',
  ANTHROPIC_API_KEY: 'sk-ant-host',
  AWS_BEARER_TOKEN_BEDROCK: 'host-bearer',
  AWS_ACCESS_KEY_ID: 'AKIAHOST',
  AWS_SECRET_ACCESS_KEY: 'host-secret',
  AWS_SESSION_TOKEN: 'host-session',
  ANTHROPIC_BEDROCK_REGION_PREFIX: 'us',
  // The host's own cloud routing: none of it may decide where a run goes.
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '1',
  CLAUDE_CODE_USE_MANTLE: '1',
  CLAUDE_CODE_SKIP_BEDROCK_AUTH: '1',
  ANTHROPIC_BEDROCK_BASE_URL: 'https://bedrock.host.example',
  ANTHROPIC_BEDROCK_MANTLE_BASE_URL: 'https://mantle.host.example',
  AWS_PROFILE: 'host-profile',
  AWS_REGION: 'us-east-1',
};

describe('buildSdkEnv on a Bedrock account', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const [k, v] of Object.entries(HOST_SECRETS)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('sets Bedrock, the profile, region and prefix, and strips every host credential', async () => {
    const { buildSdkEnv } = await import('../src/providers/claude/env.js');
    const { env } = buildSdkEnv({
      prompt: 'x',
      cwd: '/tmp',
      abortController: new AbortController(),
      oauthAccessToken: '',
      bedrock,
    });
    expect(env['CLAUDE_CODE_USE_BEDROCK']).toBe('1');
    expect(env['AWS_PROFILE']).toBe('work');
    expect(env['AWS_REGION']).toBe('eu-west-2');
    expect(env['ANTHROPIC_BEDROCK_REGION_PREFIX']).toBe('eu');
    expect(env['CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK']).toBe('1');
    for (const name of [
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'AWS_BEARER_TOKEN_BEDROCK',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
    ]) {
      expect(name in env, name).toBe(false);
    }
    // The host's own Bedrock endpoint, auth skip and other clouds never reach a Bedrock run.
    for (const name of [
      'ANTHROPIC_BEDROCK_BASE_URL',
      'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
      'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_USE_MANTLE',
    ]) {
      expect(name in env, name).toBe(false);
    }
    // The strip is on the copy only.
    expect(process.env['AWS_ACCESS_KEY_ID']).toBe('AKIAHOST');
  });

  // A subscription, API-key or endpoint turn cannot silently run on the host's AWS.
  for (const [what, extra] of [
    ['a subscription token', { oauthAccessToken: 'tok' }],
    ['an API key', { oauthAccessToken: 'sk-ant-api03-key' }],
    [
      'a model endpoint',
      { oauthAccessToken: '', modelEndpoint: { baseUrl: 'http://127.0.0.1:4000' } },
    ],
  ] as const) {
    it(`a run on ${what} carries none of the host's Bedrock settings, and keeps its AWS profile for the agent's shell`, async () => {
      const { buildSdkEnv } = await import('../src/providers/claude/env.js');
      const { env } = buildSdkEnv({
        prompt: 'x',
        cwd: '/tmp',
        abortController: new AbortController(),
        ...extra,
      });
      for (const name of [
        'CLAUDE_CODE_USE_BEDROCK',
        'CLAUDE_CODE_USE_VERTEX',
        'CLAUDE_CODE_USE_MANTLE',
        'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
        'ANTHROPIC_BEDROCK_BASE_URL',
        'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
        'ANTHROPIC_BEDROCK_REGION_PREFIX',
        'AWS_BEARER_TOKEN_BEDROCK',
      ]) {
        expect(name in env, name).toBe(false);
      }
      expect(env['AWS_PROFILE']).toBe('host-profile');
      expect(env['AWS_REGION']).toBe('us-east-1');
      expect(env['AWS_ACCESS_KEY_ID']).toBe('AKIAHOST');
    });
  }

  it('leaves the prefix to Claude Code for auto, even one the host set', async () => {
    const { buildSdkEnv } = await import('../src/providers/claude/env.js');
    const { env } = buildSdkEnv({
      prompt: 'x',
      cwd: '/tmp',
      abortController: new AbortController(),
      oauthAccessToken: '',
      bedrock: { ...bedrock, regionPrefix: 'auto' },
    });
    expect('ANTHROPIC_BEDROCK_REGION_PREFIX' in env).toBe(false);
    expect(env['CLAUDE_CODE_USE_BEDROCK']).toBe('1');
  });

  it('refuses a Bedrock run that also carries a token', async () => {
    const { buildSdkEnv } = await import('../src/providers/claude/env.js');
    expect(() =>
      buildSdkEnv({
        prompt: 'x',
        cwd: '/tmp',
        abortController: new AbortController(),
        oauthAccessToken: 'tok',
        bedrock,
      }),
    ).toThrow(/Bedrock/);
  });

  it('a token run is untouched by Bedrock', async () => {
    const { buildSdkEnv } = await import('../src/providers/claude/env.js');
    const { env } = buildSdkEnv({
      prompt: 'x',
      cwd: '/tmp',
      abortController: new AbortController(),
      oauthAccessToken: 'tok',
    });
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe('tok');
    expect('CLAUDE_CODE_USE_BEDROCK' in env).toBe(false);
  });

  it('the real backend hands the SDK the Bedrock env and reports a failed result’s cost', async () => {
    queryCalls.length = 0;
    nextMessages = [
      {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['boom'],
        total_cost_usd: 0.25,
      },
    ];
    const { createRealSdkBackend } = await import('../src/sdkBackend.js');
    const costs: number[] = [];
    const stream = createRealSdkBackend().run({
      prompt: 'hello',
      cwd: '/tmp',
      abortController: new AbortController(),
      oauthAccessToken: '',
      bedrock,
      onResultCost: (c) => costs.push(c),
    });
    await expect(
      (async () => {
        for await (const _ of stream) void _;
      })(),
    ).rejects.toThrow();
    const env = queryCalls[0]!.options.env as Record<string, string | undefined>;
    expect(env['AWS_PROFILE']).toBe('work');
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
    expect(costs).toEqual([0.25]);
    nextMessages = [{ type: 'result', subtype: 'success' }];
  });
});

describe('withBedrockSpend', () => {
  const result = (cost: number): SdkEnvelope => ({
    type: 'result',
    sessionId: 's1',
    raw: { type: 'result', subtype: 'success', total_cost_usd: cost },
  });

  it('reports a Bedrock run’s cost against its account', async () => {
    const { createMockSdkBackend } = await import('../src/providers/claude/mock.js');
    const { withBedrockSpend } = await import('../src/bedrockAccounts.js');
    const mock = createMockSdkBackend({ turnDelayMs: 0 });
    const spent: Array<[string, number]> = [];
    const backend = withBedrockSpend(
      mock,
      (id, c) => spent.push([id, c]),
      () => 100,
    );
    mock.enqueue([{ type: 'assistant', content: 'hi' }, result(0.0123)]);
    for await (const _ of backend.run({
      prompt: 'p',
      cwd: '/tmp',
      abortController: new AbortController(),
      oauthAccessToken: '',
      bedrock,
    }))
      void _;
    expect(spent).toEqual([['b1', 0.0123]]);
  });

  it('gives every Bedrock run a budget, and runs at once stay inside the cap together', async () => {
    const { withBedrockSpend } = await import('../src/bedrockAccounts.js');
    const budgets: Array<number | undefined> = [];
    const releases: Array<() => void> = [];
    const fake = {
      run(opts: { maxBudgetUsd?: number }) {
        budgets.push(opts.maxBudgetUsd);
        return (async function* () {
          await new Promise<void>((r) => releases.push(r));
        })();
      },
    } as never;
    const backend = withBedrockSpend(
      fake,
      () => {},
      () => 100,
    );
    const start = () =>
      backend
        .run({
          prompt: 'p',
          cwd: '/tmp',
          abortController: new AbortController(),
          oauthAccessToken: '',
          bedrock,
        })
        [Symbol.asyncIterator]();
    const runs = [start(), start(), start()];
    const pending = runs.map((it) => it.next());
    await new Promise((r) => setTimeout(r, 0));
    expect(budgets).toEqual([50, 25, 12.5]);
    expect(budgets.reduce((a, b) => a! + b!, 0)).toBeLessThan(100);
    for (const r of releases) r();
    await Promise.all(pending);
    // Once they finish their budgets are free again.
    start().next();
    await new Promise((r) => setTimeout(r, 0));
    expect(budgets[3]).toBe(50);
  });

  it('refuses a Bedrock run when nothing is left of the cap', async () => {
    const { createMockSdkBackend } = await import('../src/providers/claude/mock.js');
    const { withBedrockSpend } = await import('../src/bedrockAccounts.js');
    const mock = createMockSdkBackend({ turnDelayMs: 0 });
    const backend = withBedrockSpend(
      mock,
      () => {},
      () => 0,
    );
    const it = backend
      .run({
        prompt: 'p',
        cwd: '/tmp',
        abortController: new AbortController(),
        oauthAccessToken: '',
        bedrock,
      })
      [Symbol.asyncIterator]();
    await expect(it.next()).rejects.toThrow(/Monthly spending cap reached/);
    expect(mock.lastOptions()).toBeUndefined();
  });

  it('reports nothing for a run on a token', async () => {
    const { createMockSdkBackend } = await import('../src/providers/claude/mock.js');
    const { withBedrockSpend } = await import('../src/bedrockAccounts.js');
    const mock = createMockSdkBackend({ turnDelayMs: 0 });
    const spent: unknown[] = [];
    const backend = withBedrockSpend(
      mock,
      (id, c) => spent.push([id, c]),
      () => 100,
    );
    mock.enqueue([result(0.5)]);
    for await (const _ of backend.run({
      prompt: 'p',
      cwd: '/tmp',
      abortController: new AbortController(),
      oauthAccessToken: 'tok',
    }))
      void _;
    expect(spent).toEqual([]);
  });
});

// Claude Code applies a settings file's `env` over the process environment, so
// Patch restates its cloud choice in the flag layer, which outranks them all.
describe('settings files cannot move a run to another cloud', () => {
  let dir: string;
  beforeEach(async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    dir = mkdtempSync(`${tmpdir()}/patch-flag-settings-`);
  });
  afterEach(async () => {
    const { rmSync } = await import('node:fs');
    rmSync(dir, { recursive: true, force: true });
  });
  const writeSettings = async (rel: string, env: Record<string, string>) => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { dirname, join } = await import('node:path');
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), JSON.stringify({ env }));
  };

  it('passes explicit switches in the flag layer: off for a token run, the account for Bedrock', async () => {
    queryCalls.length = 0;
    // The user's own settings say Bedrock on another profile; the project's says Vertex.
    await writeSettings('config/settings.json', {
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_PROFILE: 'personal',
    });
    await writeSettings('project/.claude/settings.json', { CLAUDE_CODE_USE_VERTEX: '1' });
    const { createRealSdkBackend } = await import('../src/sdkBackend.js');
    const drain = async (opts: Record<string, unknown>) => {
      for await (const _ of createRealSdkBackend().run({
        prompt: 'hello',
        cwd: `${dir}/project`,
        configDir: `${dir}/config`,
        abortController: new AbortController(),
        ...opts,
      } as never))
        void _;
    };
    await drain({ oauthAccessToken: 'tok' });
    await drain({ oauthAccessToken: '', bedrock, memoryEnabled: false });
    const flag = (i: number) =>
      queryCalls[i]!.options.settings as {
        env: Record<string, string>;
        autoMemoryEnabled?: boolean;
      };
    expect(flag(0).env).toEqual({
      CLAUDE_CODE_USE_BEDROCK: '0',
      CLAUDE_CODE_USE_VERTEX: '0',
      CLAUDE_CODE_USE_MANTLE: '0',
      CLAUDE_CODE_SKIP_BEDROCK_AUTH: '0',
    });
    expect(flag(1).env).toMatchObject({
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '0',
      AWS_PROFILE: 'work',
      AWS_REGION: 'eu-west-2',
      ANTHROPIC_BEDROCK_REGION_PREFIX: 'eu',
    });
    expect(flag(1).autoMemoryEnabled).toBe(false);
  });

  it('refuses a Bedrock run whose settings file sets a variable it needs absent, naming both', async () => {
    queryCalls.length = 0;
    await writeSettings('project/.claude/settings.local.json', { AWS_ACCESS_KEY_ID: 'AKIA...' });
    const { createRealSdkBackend } = await import('../src/sdkBackend.js');
    const stream = createRealSdkBackend().run({
      prompt: 'hello',
      cwd: `${dir}/project`,
      configDir: `${dir}/config`,
      abortController: new AbortController(),
      oauthAccessToken: '',
      bedrock,
    });
    await expect(
      (async () => {
        for await (const _ of stream) void _;
      })(),
    ).rejects.toThrow(/settings\.local\.json sets AWS_ACCESS_KEY_ID/);
    expect(queryCalls).toHaveLength(0);
  });
});
