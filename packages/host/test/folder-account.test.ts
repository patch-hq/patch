import { describe, expect, it } from 'vitest';
import { folderAccountFor } from '../src/folderAccount.js';

const rules = [
  { hostId: 'mac', folder: '/p/bcyc', accountId: 'bc' },
  { hostId: 'mac', folder: '/p/bcyc/deep', accountId: 'deep' },
  { hostId: 'other', folder: '/p/bcyc', accountId: 'elsewhere' },
];

describe('folderAccountFor', () => {
  it('names the account for the folder itself and for folders inside it', () => {
    expect(folderAccountFor(rules, 'mac', '/p/bcyc', ['bc', 'deep'])).toBe('bc');
    expect(folderAccountFor(rules, 'mac', '/p/bcyc/research', ['bc', 'deep'])).toBe('bc');
  });
  it('prefers the deepest rule', () => {
    expect(folderAccountFor(rules, 'mac', '/p/bcyc/deep/x', ['bc', 'deep'])).toBe('deep');
  });
  it('ignores a sibling that shares a prefix, another host, and an unruled folder', () => {
    expect(folderAccountFor(rules, 'mac', '/p/bcyc-old', ['bc'])).toBeUndefined();
    expect(folderAccountFor(rules, 'mac', '/p/other', ['bc'])).toBeUndefined();
    expect(folderAccountFor(rules, 'third', '/p/bcyc', ['bc', 'elsewhere'])).toBeUndefined();
  });
  it('leaves a chat whose provider does not hold the account alone', () => {
    expect(folderAccountFor(rules, 'mac', '/p/bcyc', [])).toBeUndefined();
  });
});
