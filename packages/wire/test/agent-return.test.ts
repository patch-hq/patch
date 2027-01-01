import { describe, it, expect } from 'vitest';
import { formatAgentReturn } from '../src/index.js';

describe('agent return', () => {
  it('names the agent in front of its whole reply', () => {
    expect(formatAgentReturn('Folk history', 'abc-123', 'line one\n\nline two')).toBe(
      '[from Folk history; agent abc-123] line one\n\nline two',
    );
  });
});
