// Settings → Tools (mcpServers.ts): the account's MCP server list as a chat receives it.

import { describe, expect, it } from 'vitest';
import { enabledMcpServers, mcpAppServers } from '../src/mcpServers.js';
import { codexDisabledMcpTools, codexMcpServers } from '../src/codexBackend.js';
import { MCP_TOOL_TIMEOUT_MS } from '../src/providers/claude/env.js';
import { buildSdkEnv } from '../src/providers/claude/env.js';

/** What Codex is told of the `patch` server beside how to start it. */
const PATCH_SERVER = {
  env_vars: ['PATCH_CHAT_BEARER'],
  tool_timeout_sec: expect.any(Number) as number,
  enabled: true,
};

describe('enabledMcpServers', () => {
  const other = { name: 'mine', command: 'x', args: [], env: {}, enabled: true };

  it('a chat gets only the enabled entries, in list order', () => {
    const list = [
      { ...other, name: 'a' },
      { ...other, name: 'b', enabled: false },
      { ...other, name: 'c' },
    ];
    expect(enabledMcpServers(list).map((s) => s.name)).toEqual(['a', 'c']);
  });
});

describe('mcpAppServers', () => {
  const base = { name: 'x', command: 'x', args: [], env: {}, enabled: false, voice: false };

  it('includes a voice-only server, so its tool boxes can reach it', () => {
    const harness = [
      { ...base, name: 'agent', enabled: true },
      { ...base, name: 'home-assistant', voice: true },
      { ...base, name: 'neither' },
    ];
    const claude = [{ ...base, name: 'folder', enabled: true }];
    expect(mcpAppServers(claude, harness).map((s) => s.name)).toEqual([
      'folder',
      'agent',
      'home-assistant',
    ]);
  });
});

describe('codexMcpServers', () => {
  const patch = { command: 'node', args: ['tools.js'], env: { A: '1' } };

  it('gives a Codex chat patch first, then the same enabled servers a Claude chat gets', () => {
    const servers = codexMcpServers({
      mcpServer: patch,
      extraMcpServers: [
        { name: 'playwright', command: 'npx', args: ['@playwright/mcp@0.0.83'], env: {} },
        { name: 'mine', command: '/opt/m', args: [], env: { K: 'v' } },
      ],
    });
    expect(Object.keys(servers!)).toEqual(['patch', 'playwright', 'mine']);
    expect(servers).toEqual({
      patch: { ...patch, ...PATCH_SERVER },
      playwright: { command: 'npx', args: ['@playwright/mcp@0.0.83'], env: {}, enabled: true },
      mine: { command: '/opt/m', args: [], env: { K: 'v' }, enabled: true },
    });
  });

  it('is patch alone with no extras, and nothing without a patch tools server', () => {
    // The token's name, never its value: Codex passes that variable of its own on to the server.
    expect(codexMcpServers({ mcpServer: patch })).toEqual({
      patch: { ...patch, ...PATCH_SERVER },
    });
    expect(
      codexMcpServers({ extraMcpServers: [{ name: 'mine', command: 'm', args: [], env: {} }] }),
    ).toBeUndefined();
  });
});

describe('how long Codex waits on a patch tool', () => {
  it('is the limit Patch gives every tool call of its own, in whole seconds', () => {
    const servers = codexMcpServers({ mcpServer: { command: 'node', args: [], env: {} } });
    const seconds = servers!['patch']!['tool_timeout_sec'] as number;
    expect(seconds).toBe(Math.floor(MCP_TOOL_TIMEOUT_MS / 1000));
    // `setTimeout` fires at once past 2^31-1 ms.
    expect(seconds * 1000).toBeLessThanOrEqual(2 ** 31 - 1);
  });
});

describe('Codex tool exclusions', () => {
  const patch = { command: 'node', args: ['tools.js'], env: {} };

  it('switches excluded MCP tools off on their own server with disabled_tools', () => {
    const servers = codexMcpServers({
      mcpServer: patch,
      disabledTools: ['mcp__patch__patch_notify', 'mcp__patch__patch_report'],
    });
    expect(servers).toEqual({
      patch: {
        ...patch,
        ...PATCH_SERVER,
        disabled_tools: ['patch_notify', 'patch_report'],
      },
    });
  });

  it('reports native tool names as unsupported instead of dropping them', () => {
    expect(codexDisabledMcpTools(['Bash', 'mcp__patch__patch_notify']).unsupported).toEqual([
      'Bash',
    ]);
  });
});

describe('Patch tools server switched off (patchMcpOff)', () => {
  const patch = { command: 'node', args: ['tools.js'], env: {} };
  const extra = [{ name: 'mine', command: '/opt/m', args: [], env: { K: 'v' } }];
  const base = {
    prompt: 'x',
    cwd: '/tmp',
    oauthAccessToken: 'tok',
    abortController: new AbortController(),
  };

  it('a Claude chat keeps the host list but loses patch', () => {
    const on = buildSdkEnv({ ...base, mcpServer: patch, extraMcpServers: extra });
    expect(Object.keys(on.mcpServers!)).toEqual(['patch', 'mine']);
    const off = buildSdkEnv({
      ...base,
      mcpServer: patch,
      extraMcpServers: extra,
      patchMcpOff: true,
    });
    expect(Object.keys(off.mcpServers!)).toEqual(['mine']);
  });

  it('a Codex chat keeps the host list but loses patch', () => {
    const off = codexMcpServers({ mcpServer: patch, extraMcpServers: extra, patchMcpOff: true });
    expect(Object.keys(off!)).toEqual(['mine']);
  });
});
