import { describe, expect, it } from 'vitest';
import { inLineage, lineageOf } from '../src/index.js';

const row = (chatId: string, startedBy?: string) => ({ chatId, startedBy });

describe('inLineage', () => {
  it('reaches itself, its parent and its children', () => {
    expect(inLineage(row('a'), row('a'))).toBe(true);
    expect(inLineage(row('child', 'parent'), row('parent'))).toBe(true);
    expect(inLineage(row('parent'), row('child', 'parent'))).toBe(true);
  });

  it('does not reach a sibling, a grandparent or a stranger', () => {
    expect(inLineage(row('a', 'p'), row('b', 'p'))).toBe(false);
    expect(inLineage(row('c', 'b'), row('a'))).toBe(false);
    expect(inLineage(row('a'), row('b'))).toBe(false);
  });

  it('reads the parent of a spawned chat and of a subagent from a chat row', () => {
    expect(lineageOf({ chatId: 'x', parentChatId: 'p' })).toEqual({ chatId: 'x', startedBy: 'p' });
    expect(lineageOf({ chatId: 'x', subagentOf: 's' })).toEqual({ chatId: 'x', startedBy: 's' });
    expect(lineageOf({ chatId: 'x' })).toEqual({ chatId: 'x', startedBy: undefined });
  });
});
