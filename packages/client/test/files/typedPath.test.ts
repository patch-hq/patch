import { describe, expect, it } from 'vitest';
import { absolutePath, newFilePlace } from '../../src/files/typedPath.js';

describe('absolutePath', () => {
  it.each([
    ['/a/b/', '/a/b'],
    ['/a/./b/../c', '/a/c'],
    ['/../..', '/'],
    ['/', '/'],
    ['~', '/home/me'],
    [' ~ ', '/home/me'],
    ['~/x/', '/home/me/x'],
    ['  /a//b  ', '/a/b'],
  ])('%s is %s', (typed, want) => {
    expect(absolutePath(typed, '/home/me/')).toBe(want);
  });

  it.each(['abc', '~other/x', '', './x'])('%j names no host path', (typed) => {
    expect(absolutePath(typed, '/home/me')).toBeNull();
  });

  it('refuses ~ while the home is not known', () => {
    expect(absolutePath('~/x', null)).toBeNull();
  });
});

describe('newFilePlace', () => {
  it.each([
    ['', '/p', ''],
    ['ideas.md', '/p', 'ideas.md'],
    [' docs/ideas.md ', '/p/docs', 'ideas.md'],
    ['~/notes/ideas.md', '/home/me/notes', 'ideas.md'],
    ['~/notes/', '/home/me/notes', ''],
    ['~', '/home/me', ''],
    ['/top.txt', '/', 'top.txt'],
    ['/', '/', ''],
  ])('%j goes in %s as %j', (typed, folder, name) => {
    expect(newFilePlace(typed, '/p', '/home/me')).toEqual({ folder, name });
  });

  it('is nowhere for a path that cannot be placed', () => {
    expect(newFilePlace('~/x', '/p', null)).toBeNull();
    expect(newFilePlace('~other/x', '/p', '/home/me')).toBeNull();
  });

  it('works from the root of the disk', () => {
    expect(newFilePlace('a.txt', '/', '/home/me')).toEqual({ folder: '/', name: 'a.txt' });
  });
});
