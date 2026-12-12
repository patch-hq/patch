// A one-tool MCP server over stdio that states instructions at connect, for the capture test.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const withInstructions = process.argv[2] !== 'none';
const server = new McpServer(
  { name: 'fixture', version: '1.0.0' },
  withInstructions ? { instructions: 'Search before you answer.' } : {},
);
server.tool('ping', 'Answers pong', async () => ({ content: [{ type: 'text', text: 'pong' }] }));
await server.connect(new StdioServerTransport());
