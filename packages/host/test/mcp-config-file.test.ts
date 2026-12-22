import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { splitMcpConfig } from '../src/providers/claude/mcpConfigFile.js';

const patch = { type: 'stdio' as const, command: 'node', args: [], env: { KEY_FILE: '/k' } };
const remote = {
  type: 'http' as const,
  url: 'https://x/mcp',
  headers: { Authorization: 'secret' },
};
const local = { type: 'stdio' as const, command: '/m', args: [], env: { API_KEY: 'secret' } };
const bare = { type: 'http' as const, url: 'http://127.0.0.1:1/mcp' };

describe('MCP servers that carry secrets', () => {
  it('leave the command line for a private file, removed afterwards', () => {
    const out = splitMcpConfig({ patch, remote, local, bare });
    expect(Object.keys(out.inline)).toEqual(['patch', 'bare']);
    expect(JSON.stringify(out.inline)).not.toContain('secret');
    expect(JSON.parse(readFileSync(out.file!, 'utf8'))).toEqual({ mcpServers: { remote, local } });
    if (process.platform !== 'win32') expect(statSync(out.file!).mode & 0o777).toBe(0o600);
    out.remove();
    expect(existsSync(out.file!)).toBe(false);
  });

  it('writes nothing when none do', () => {
    expect(splitMcpConfig({ patch, bare }).file).toBeUndefined();
  });
});
