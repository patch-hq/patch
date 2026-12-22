// Local models as harness endpoints (spec/02 § Provider adapters): an Anthropic-compatible
// endpoint runs Claude Code pointed at it, on no Claude account.

import { describe, expect, it } from 'vitest';
import { ENDPOINT_NO_KEY, buildSdkEnv } from '../src/providers/claude/env.js';
import { type SdkRunOptions } from '../src/sdkBackend.js';

const base = {
  prompt: 'p',
  cwd: '/tmp',
  abortController: new AbortController(),
} as const;

describe('Claude Code on an Anthropic-compatible endpoint', () => {
  it('points Claude Code at the endpoint with its key, and carries no Claude credential', () => {
    const before = { ...process.env };
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'host-own-token';
    process.env['ANTHROPIC_AUTH_TOKEN'] = 'host-own-auth';
    try {
      const { env } = buildSdkEnv({
        ...base,
        oauthAccessToken: '',
        modelEndpoint: { baseUrl: 'http://127.0.0.1:4000', key: 'sk-router-key-123456' },
      } as SdkRunOptions);
      expect(env['ANTHROPIC_BASE_URL']).toBe('http://127.0.0.1:4000');
      expect(env['ANTHROPIC_AUTH_TOKEN']).toBe('sk-router-key-123456');
      expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
      expect(env['ANTHROPIC_API_KEY']).toBeUndefined();

      const keyless = buildSdkEnv({
        ...base,
        oauthAccessToken: '',
        modelEndpoint: { baseUrl: 'http://127.0.0.1:4000' },
      } as SdkRunOptions).env;
      // No key: nothing of the host's own reaches the endpoint, and a token is
      // still set so Claude Code never falls back to a stored Claude login.
      expect(keyless['ANTHROPIC_AUTH_TOKEN']).toBe(ENDPOINT_NO_KEY);
      expect(keyless['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
      expect(keyless['ANTHROPIC_API_KEY']).toBeUndefined();
    } finally {
      process.env = before;
    }
  });

  it('an ordinary Claude turn still runs on the account token', () => {
    const { env } = buildSdkEnv({ ...base, oauthAccessToken: 'sk-ant-oat01-x' } as SdkRunOptions);
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe('sk-ant-oat01-x');
  });
});
