import { describe, expect, it } from 'vitest';
import type { ChatQuery } from '@patch/wire';
import {
  NO_SELECTION,
  isSelected,
  selectAll,
  selectedCount,
  targetOf,
  toggle,
  withTotal,
} from '../src/lib/chatQuerySelection.js';

const query: ChatQuery = { section: 'archived' };

describe('chat query selection', () => {
  it('picks and unpicks single chats, and names them by id', () => {
    const s = toggle(toggle(NO_SELECTION, 'a'), 'b');
    expect(selectedCount(s)).toBe(2);
    expect(targetOf(toggle(s, 'a'), query)).toEqual({ ids: ['b'] });
  });

  it('select all counts the whole query, minus what was taken back out', () => {
    const s = toggle(toggle(selectAll(1700), 'x'), 'y');
    expect(selectedCount(s)).toBe(1698);
    expect(isSelected(s, 'x')).toBe(false);
    expect(isSelected(s, 'z')).toBe(true);
    expect(targetOf(s, query)).toEqual({ query, except: ['x', 'y'], expectedTotal: 1700 });
  });

  it('a picked set reports membership, and a new total leaves it be', () => {
    const s = toggle(NO_SELECTION, 'a');
    expect(isSelected(s, 'a')).toBe(true);
    expect(isSelected(s, 'b')).toBe(false);
    expect(withTotal(s, 5)).toBe(s);
  });

  it('puts a deselected chat back by toggling it again', () => {
    const s = toggle(toggle(selectAll(10), 'x'), 'x');
    expect(selectedCount(s)).toBe(10);
  });

  it('keeps the deselections when the total is confirmed anew, and never mutates', () => {
    const before = toggle(selectAll(10), 'x');
    const after = withTotal(before, 12);
    expect(selectedCount(after)).toBe(11);
    expect(targetOf(after, query)).toMatchObject({ expectedTotal: 12, except: ['x'] });
    expect(selectedCount(before)).toBe(9);
  });
});
