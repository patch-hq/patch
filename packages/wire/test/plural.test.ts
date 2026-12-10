import { describe, expect, it } from 'vitest';
import { count, plural } from '../src/plural.js';

describe('plural', () => {
  it('picks the singular only for exactly one', () => {
    expect(plural(1, 'chat')).toBe('chat');
    expect(plural(0, 'chat')).toBe('chats');
    expect(plural(2, 'chat')).toBe('chats');
  });
  it('takes an irregular plural', () => {
    expect(plural(1, 'person', 'people')).toBe('person');
    expect(plural(3, 'person', 'people')).toBe('people');
  });
  it('count prefixes the number', () => {
    expect(count(1, 'chat')).toBe('1 chat');
    expect(count(3, 'person', 'people')).toBe('3 people');
  });
});
