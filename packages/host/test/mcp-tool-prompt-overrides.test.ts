// Tool prompt overrides (spec/06 § Tool prompts): an edit of a Patch tool's description or of one
// of its parameters' descriptions reaches the model through the MCP child's tool list. The edits
// are catalogue ids (`tool.<name>`, `tool.<name>.<param>`), the same mechanism as every prompt.

import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { GENERATED_TOOL_PROMPTS, patchToolPromptId } from '@patch/wire';
import {
  buildPatchToolsServer,
  parseToolPromptOverrides,
  patchToolDescriptions,
} from '../src/mcp.js';
import { testChatToken } from './helpers/controlDeps.js';

async function listTools(toolPromptOverrides?: Record<string, string>) {
  const server = buildPatchToolsServer({
    hostSocketPath: '/dev/null',
    chatToken: testChatToken('test-chat'),
    ...(toolPromptOverrides ? { toolPromptOverrides } : {}),
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([client.connect(c), server.connect(s)]);
  return (await client.listTools()).tools;
}

describe('tool prompt overrides', () => {
  it('replaces only the named tool description', async () => {
    const before = await listTools();
    const after = await listTools({ 'tool.patch_peek': 'Edited peek.' });
    const desc = (tools: typeof before, n: string) => tools.find((t) => t.name === n)?.description;
    expect(desc(after, 'patch_peek')).toBe('Edited peek.');
    expect(desc(after, 'patch_history')).toBe(desc(before, 'patch_history'));
  });

  it('replaces one parameter description, and a nested one, and nothing else', async () => {
    const before = await listTools();
    const params = (id: string) => GENERATED_TOOL_PROMPTS.patch.find((t) => t.name === id)!.params;
    const top = params('patch_peek')[0]!;
    const withNested = GENERATED_TOOL_PROMPTS.patch.find((t) =>
      t.params.some((p) => p.path.includes('[]')),
    )!;
    const nested = withNested.params.find((p) => p.path.includes('[]'))!;
    const after = await listTools({
      [patchToolPromptId('patch_peek', top.path)]: 'Edited parameter.',
      [patchToolPromptId(withNested.name, nested.path)]: 'Edited nested.',
    });
    const schema = (tools: typeof before, n: string) =>
      JSON.stringify(tools.find((t) => t.name === n)?.inputSchema);
    expect(schema(after, 'patch_peek')).toContain('Edited parameter.');
    expect(schema(after, 'patch_peek')).not.toContain(top.description);
    expect(schema(after, withNested.name)).toContain('Edited nested.');
    expect(schema(after, 'patch_history')).toBe(schema(before, 'patch_history'));
    // The description is untouched by a parameter edit.
    expect(after.find((t) => t.name === 'patch_peek')?.description).toBe(
      before.find((t) => t.name === 'patch_peek')?.description,
    );
  });

  it('keeps refusing arguments the tool does not declare', async () => {
    const server = buildPatchToolsServer({
      hostSocketPath: '/dev/null',
      chatToken: testChatToken('c'),
      toolPromptOverrides: { [patchToolPromptId('patch_peek', 'chat')]: 'Edited.' },
    });
    const registered = (
      server as unknown as { _registeredTools: Record<string, { inputSchema?: z.ZodTypeAny }> }
    )._registeredTools;
    expect(registered['patch_peek']!.inputSchema!.safeParse({ nonsense: 1 }).success).toBe(false);
  });

  it('applies to the browser tools that are gated until patch_browser_open', async () => {
    const server = buildPatchToolsServer({
      hostSocketPath: '/dev/null',
      chatToken: testChatToken('c'),
      toolPromptOverrides: { 'tool.patch_browser_open': 'Edited open.' },
    });
    const [c, s] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([client.connect(c), server.connect(s)]);
    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === 'patch_browser_open')?.description).toBe('Edited open.');
  });

  it('exposes every built-in description by tool name', () => {
    const defaults = patchToolDescriptions();
    expect(defaults['patch_peek']).toContain('chat');
    expect(Object.values(defaults).every((d) => d.length > 0)).toBe(true);
  });

  it("accepts the host's answer and refuses a malformed one", () => {
    expect(parseToolPromptOverrides({})).toEqual({});
    expect(parseToolPromptOverrides({ a: 'b' })).toEqual({ a: 'b' });
    expect(() => parseToolPromptOverrides(undefined)).toThrow(/not an object/);
    expect(() => parseToolPromptOverrides([])).toThrow(/not an object/);
    expect(() => parseToolPromptOverrides({ a: 1 })).toThrow(/not a string/);
  });
});
