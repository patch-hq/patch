import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpServerConfig } from '@patch/wire';
import { VoiceToolbox } from '../../src/audio/voiceTools.js';

/**
 * A toolbox over one real MCP server (`home`, with a GetState tool) joined by an
 * in-memory transport, so a test can have the server add a tool mid-call and the
 * real `notifications/tools/list_changed` reaches the call.
 */
export function liveToolbox(): { toolbox: VoiceToolbox; addTool: () => void } {
  const server = new McpServer({ name: 'home', version: '1.0.0' });
  server.tool('GetState', 'Read an entity', { entity: z.string() }, async () => ({
    content: [{ type: 'text', text: 'on' }],
  }));
  const config = {
    name: 'home',
    url: 'http://ha.local/api/mcp',
    enabled: true,
    voice: true,
    voiceOff: [],
  } as McpServerConfig;
  const toolbox = new VoiceToolbox({
    logger: pino({ level: 'silent' }),
    servers: () => [config],
    groupsOff: () => [],
    secrets: () => undefined,
    connect: async (_spec, changed) => {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      const client = new Client({ name: 't', version: '1' });
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => changed());
      await client.connect(a);
      return client;
    },
  });
  return {
    toolbox,
    addTool: () => {
      server.tool('SetLight', 'Set a light', { entity: z.string() }, async () => ({
        content: [{ type: 'text', text: 'ok' }],
      }));
    },
  };
}
