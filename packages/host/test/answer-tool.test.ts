// The in-process tool a one-shot inference answers through (the goal judge's
// `give_verdict`): offered and allowed, with the schema as given.

import { describe, it, expect } from 'vitest';
import { answerToolOptions } from '../src/providers/claude/options.js';

describe('answerToolOptions', () => {
  it('adds nothing without a tool', async () => {
    expect(await answerToolOptions(undefined)).toEqual({});
  });

  it('allows the tool and serves it from an in-process server', async () => {
    const out = await answerToolOptions({
      server: 'judge',
      name: 'give_verdict',
      description: 'Rule.',
      inputSchema: { properties: { verdict: { type: 'string' } }, required: ['verdict'] },
    });
    expect(out.allowedTools).toEqual(['mcp__judge__give_verdict']);
    const server = out.mcpServers?.['judge'] as { type: string; name: string; instance: unknown };
    expect(server.type).toBe('sdk');
    expect(server.name).toBe('judge');
    expect(server.instance).toBeDefined();
  });
});
