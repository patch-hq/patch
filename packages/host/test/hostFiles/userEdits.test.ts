// The "Document edited" note owed to a chat's next turn (spec/02 § Notes to the agent).

import { describe, expect, it } from 'vitest';
import { changedRegionDiff, MAX_DIFF_CHARS, UserEdits } from '../../src/hostFiles/userEdits.js';

const chats = [
  { chatId: 'c1', folder: '/work/proj' },
  { chatId: 'c2', folder: '/work/other' },
  { chatId: 'c3', folder: '/work/proj/sub' },
];
const make = (): UserEdits => new UserEdits({ chats: () => chats });

describe('UserEdits', () => {
  it('owes a diff to every chat whose folder holds the saved file, by path', () => {
    const u = make();
    u.noteSaved('/work/proj/sub/a.md', 'old\n', 'new\n');
    expect(u.consume('c1', '/work/proj')).toContain('sub/a.md');
    expect(u.consume('c3', '/work/proj/sub')).toContain('a.md');
    expect(u.consume('c2', '/work/other')).toBe('');
  });

  it('shows the lines that changed, with their numbers, not the whole file', () => {
    const u = make();
    u.noteSaved('/work/proj/a.md', 'l1\nl2\nl3\nl4\n', 'l1\nl2\nCHANGED\nl4\n');
    const note = u.consume('c1', '/work/proj');
    expect(note).toContain('@@ -3,1 +3,1 @@');
    expect(note).toContain('-l3');
    expect(note).toContain('+CHANGED');
    expect(note).not.toContain('l1');
  });

  it('diffs several saves from the first baseline to the latest, as one change', () => {
    const u = make();
    u.noteSaved('/work/proj/a.md', 'a\n', 'b\n');
    u.noteSaved('/work/proj/a.md', 'b\n', 'c\n');
    const note = u.consume('c1', '/work/proj');
    expect(note).toContain('-a');
    expect(note).toContain('+c');
    expect(note).not.toContain('+b');
  });

  it('reports nothing for a file saved back to what it was', () => {
    const u = make();
    u.noteSaved('/work/proj/a.md', 'a\n', 'b\n');
    u.noteSaved('/work/proj/a.md', 'b\n', 'a\n');
    expect(u.consume('c1', '/work/proj')).toBe('');
  });

  it('clears what it delivers', () => {
    const u = make();
    u.noteSaved('/work/proj/a.md', 'a\n', 'b\n');
    expect(u.consume('c1', '/work/proj')).not.toBe('');
    expect(u.consume('c1', '/work/proj')).toBe('');
  });

  it('names a changed region too long to show, and a file too big to keep', () => {
    const u = make();
    const big = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join('\n');
    expect(big.length).toBeGreaterThan(MAX_DIFF_CHARS);
    u.noteSaved('/work/proj/a.txt', 'x\n', `${big}\n`);
    expect(u.consume('c1', '/work/proj')).toContain('too long to show');
    u.noteSaved('/work/proj/huge.txt', 'x', 'y'.repeat(2 * 1024 * 1024));
    expect(u.consume('c1', '/work/proj')).toContain('too large to show a diff');
  });
});

describe('changedRegionDiff', () => {
  it('handles a pure addition and a pure deletion', () => {
    expect(changedRegionDiff('f', 'a\n', 'a\nb\n')).toContain('+b');
    expect(changedRegionDiff('f', 'a\nb\n', 'a\n')).toContain('-b');
  });
});
