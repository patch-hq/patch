import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { testChatToken } from './helpers/controlDeps.js';

async function toolNames(browserTabsOpen?: boolean): Promise<string[]> {
  const server = buildPatchToolsServer({
    hostSocketPath: '/nonexistent.sock',
    chatToken: testChatToken('c1'),
    ...(browserTabsOpen !== undefined ? { browserTabsOpen } : {}),
  });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => t.name);
}

describe('browser tools after a restart of the tools server', () => {
  it('lists only patch_browser_open when no tab is open', async () => {
    const names = (await toolNames()).filter((n) => n.startsWith('patch_browser_'));
    expect(names).toEqual(['patch_browser_open']);
  });

  it('lists the whole toolset when a tab is already open', async () => {
    const names = await toolNames(true);
    expect(names).toContain('patch_browser_read');
    expect(names).toContain('patch_browser_handoff');
  });
});
