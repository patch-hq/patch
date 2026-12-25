import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { splitMcpConfig, tempMcpConfig } from '../src/providers/claude/mcpConfigFile.js';

const patch = { type: 'stdio' as const, command: 'node', args: [], env: { KEY_FILE: '/k' } };
const remote = {
  type: 'http' as const,
  url: 'https://x/mcp',
  headers: { Authorization: 'secret' },
};
const local = { type: 'stdio' as const, command: '/m', args: [], env: { API_KEY: 'secret' } };
const keyed = { type: 'http' as const, url: 'https://x/mcp?key=secret' };
const flagged = { type: 'stdio' as const, command: '/m', args: ['--key=secret'], env: {} };

describe('the MCP servers a person configured', () => {
  it('leave the command line for the text of a private file', () => {
    const out = splitMcpConfig({ patch, remote, local, keyed, flagged });
    expect(out.inline).toEqual({ patch });
    expect(JSON.parse(out.file!)).toEqual({ mcpServers: { remote, local, keyed, flagged } });
  });

  it('writes a temp file only its owner reads, removed afterwards', () => {
    const { file, remove } = tempMcpConfig('{}');
    expect(readFileSync(file, 'utf8')).toBe('{}');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    remove();
    expect(existsSync(file)).toBe(false);
  });

  it('needs no file when there are none', () => {
    expect(splitMcpConfig({ patch }).file).toBeUndefined();
  });
});
