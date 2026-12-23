// A chat's own shell commands need to know which chat they are in: tools like
// `pad publish` deliver the user's edits back into that chat. PATCH_CHAT_ID used
// to reach only the patch MCP child, never the Bash tool's environment.

import { describe, expect, it, vi } from 'vitest';

const queryCalls: Array<{ prompt: unknown; options: Record<string, unknown> }> = [];

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query(args: { prompt: unknown; options: Record<string, unknown> }) {
    queryCalls.push(args);
    return (async function* () {
      yield { type: 'result', subtype: 'success' };
    })();
  },
}));

async function optionsFor(
  chatId: string | undefined,
  chatToken?: string,
): Promise<Record<string, unknown>> {
  queryCalls.length = 0;
  const { createRealSdkBackend } = await import('../src/sdkBackend.js');
  const backend = createRealSdkBackend();
  for await (const _ of backend.run({
    prompt: 'hello',
    cwd: '/tmp',
    abortController: new AbortController(),
    oauthAccessToken: 'tok',
    ...(chatId !== undefined ? { chatId } : {}),
    ...(chatToken !== undefined
      ? { chatToken, mcpServer: { command: 'node', args: ['mcp.js'], env: {} } }
      : {}),
  })) {
    void _;
  }
  return queryCalls[0]!.options;
}

const envFor = async (chatId: string | undefined): Promise<Record<string, string | undefined>> =>
  (await optionsFor(chatId)).env as Record<string, string | undefined>;

describe('the chat id reaches the chat’s own tools', () => {
  it('sets PATCH_CHAT_ID in the SDK env when the run belongs to a chat', async () => {
    expect((await envFor('01CHAT')).PATCH_CHAT_ID).toBe('01CHAT');
  });

  it('does not leak a stale PATCH_CHAT_ID into a run with no chat', async () => {
    const prev = process.env.PATCH_CHAT_ID;
    process.env.PATCH_CHAT_ID = 'from-elsewhere';
    try {
      expect((await envFor(undefined)).PATCH_CHAT_ID).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.PATCH_CHAT_ID;
      else process.env.PATCH_CHAT_ID = prev;
    }
  });

  it('puts the chat token in the agent’s environment and nowhere in its MCP config', async () => {
    const options = await optionsFor('01CHAT', 'chat.01CHAT.mac');
    expect((options.env as Record<string, string>).PATCH_CHAT_BEARER).toBe('chat.01CHAT.mac');
    expect(JSON.stringify(options.mcpServers)).not.toContain('chat.01CHAT.mac');
  });

  it('does not leak a stale PATCH_CHAT_BEARER into a run with no chat', async () => {
    const prev = process.env.PATCH_CHAT_BEARER;
    process.env.PATCH_CHAT_BEARER = 'from-elsewhere';
    try {
      expect((await envFor(undefined)).PATCH_CHAT_BEARER).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.PATCH_CHAT_BEARER;
      else process.env.PATCH_CHAT_BEARER = prev;
    }
  });
});
