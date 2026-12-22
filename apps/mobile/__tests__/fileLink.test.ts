import { describe, it, expect } from 'vitest';
import { editedFile, fileLinkTarget } from '../src/lib/fileLink';

describe('fileLinkTarget', () => {
  it('reads an absolute path with an optional line', () => {
    expect(fileLinkTarget('/home/tom/a.ts')).toEqual({ path: '/home/tom/a.ts', at: {} });
    expect(fileLinkTarget('/home/tom/a.ts:12')).toEqual({
      path: '/home/tom/a.ts',
      at: { line: 12 },
    });
    expect(fileLinkTarget('file:///a/b%20c.md#L7')).toEqual({ path: '/a/b c.md', at: { line: 7 } });
  });
  it('is null for web links, relative paths and protocol-relative links', () => {
    expect(fileLinkTarget('https://example.com/a')).toBeNull();
    expect(fileLinkTarget('stores/notes.md')).toBeNull();
    expect(fileLinkTarget('//example.com/a')).toBeNull();
    expect(fileLinkTarget('patch://chats/abc')).toBeNull();
  });
});

describe('editedFile', () => {
  it('finds an Edit by the first line it wrote', () => {
    expect(
      editedFile('Edit', {
        file_path: '/p/a.ts',
        old_string: 'x',
        new_string: '\n  const y = 1;\nmore',
      }),
    ).toEqual({ path: '/p/a.ts', at: { find: '  const y = 1;' } });
  });
  it('takes the first edit of a MultiEdit, and a Write from the top', () => {
    expect(
      editedFile('MultiEdit', { file_path: '/p/a', edits: [{ old_string: 'a', new_string: 'b' }] }),
    ).toEqual({ path: '/p/a', at: { find: 'b' } });
    expect(editedFile('Write', { file_path: '/p/new.md', content: 'hi' })).toEqual({
      path: '/p/new.md',
      at: {},
    });
  });
  it('is null for other tools and for paths that are not absolute', () => {
    expect(editedFile('Read', { file_path: '/p/a' })).toBeNull();
    expect(editedFile('Edit', { file_path: 'a.ts', new_string: 'x' })).toBeNull();
    expect(editedFile(undefined, {})).toBeNull();
  });
});
