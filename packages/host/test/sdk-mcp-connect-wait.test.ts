// Claude Code holds a chat's first turn until every MCP server connects or
// MCP_TIMEOUT passes, so a connector starting cold (Granola on a host the
// Manager just moved to) held the first reply for two minutes. The wait is
// short; the shared pool and the supervisor carry a slow start on afterwards.
import { describe, it, expect } from 'vitest';
import { buildSdkEnv } from '../src/providers/claude/env.js';
import { MCP_CONNECT_WAIT_MS } from '../src/mcpSupervisor.js';

const base = {
  prompt: 'x',
  cwd: '/tmp',
  oauthAccessToken: 'tok',
  abortController: new AbortController(),
};

describe('buildSdkEnv — MCP connect wait', () => {
  it('holds a turn for its MCP servers only a few seconds', () => {
    const inherited = process.env['MCP_TIMEOUT'];
    delete process.env['MCP_TIMEOUT'];
    try {
      const { env } = buildSdkEnv(base);
      expect(env['MCP_TIMEOUT']).toBe(String(MCP_CONNECT_WAIT_MS));
      expect(MCP_CONNECT_WAIT_MS).toBeLessThanOrEqual(10_000);
    } finally {
      if (inherited !== undefined) process.env['MCP_TIMEOUT'] = inherited;
    }
  });
});
