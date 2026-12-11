// What a host kept to itself before the account shared it (`host.handoff`).

import { describe, it, expect } from 'vitest';
import type { McpServerConfig } from '@patch/wire';
import { mergeClaudeSettings, mergeMcpServers } from '../src/handoff.js';

const stdio = (name: string, command: string, enabled = true): McpServerConfig => ({
  name,
  command,
  args: [],
  env: {},
  enabled,
  voice: false,
  voiceOff: [],
});

describe('mergeMcpServers', () => {
  it('adds what the account lacks and keeps its own order first', () => {
    const merged = mergeMcpServers([stdio('a', 'x')], [stdio('b', 'y')], 'Mac');
    expect(merged.map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('takes one started the same way once, whatever its switches', () => {
    const merged = mergeMcpServers([stdio('a', 'x', false)], [stdio('a', 'x', true)], 'Mac');
    expect(merged).toEqual([stdio('a', 'x', false)]);
  });

  it('keeps a same-named server started differently, off, named for the host', () => {
    const merged = mergeMcpServers([stdio('a', 'x')], [stdio('a', 'y')], 'Mac mini');
    expect(merged.map((s) => [s.name, s.enabled])).toEqual([
      ['a', true],
      ['a-Mac-mini', false],
    ]);
  });
});

describe('mergeClaudeSettings', () => {
  it('adds the top-level keys the account lacks and keeps the ones it has', () => {
    const merged = mergeClaudeSettings('{"model":"opus"}', '{"model":"sonnet","theme":"dark"}');
    expect(JSON.parse(merged)).toEqual({ model: 'opus', theme: 'dark' });
  });

  it('leaves the text alone when nothing is new or the host’s is not an object', () => {
    expect(mergeClaudeSettings('{"a":1}', '{"a":2}')).toBe('{"a":1}');
    expect(mergeClaudeSettings('{"a":1}', 'not json')).toBe('{"a":1}');
    expect(mergeClaudeSettings('', '[1]')).toBe('');
  });

  it('starts from the host’s text when the account has none', () => {
    expect(JSON.parse(mergeClaudeSettings('', '{"a":1}'))).toEqual({ a: 1 });
  });
});
