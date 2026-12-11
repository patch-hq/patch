// The folder picker's shared text logic (spec/14 § New-chat setup row →
// folder picker, spec/15 § Folder picker sheet), used by web and the phone.

import { describe, it, expect } from 'vitest';
import {
  completePath,
  filterPathEntries,
  folderMatches,
  isPathQuery,
  shortHomePath,
  splitPathQuery,
  trimPathQuery,
} from '../src/index.js';

describe('shortHomePath', () => {
  it('shortens linux and mac home directories', () => {
    expect(shortHomePath('/home/tom/projects/x')).toBe('~/projects/x');
    expect(shortHomePath('/Users/tom/x')).toBe('~/x');
    expect(shortHomePath('/home/tom')).toBe('~');
    expect(shortHomePath('/srv/x')).toBe('/srv/x');
  });
});

describe('isPathQuery / splitPathQuery', () => {
  it('detects path-like text', () => {
    expect(isPathQuery('/a')).toBe(true);
    expect(isPathQuery('~')).toBe(true);
    expect(isPathQuery('proj')).toBe(false);
  });
  it('splits the directory from the partial segment', () => {
    expect(splitPathQuery('~/projects/po')).toEqual({ dir: '~/projects', partial: 'po' });
    expect(splitPathQuery('~/')).toEqual({ dir: '~', partial: '' });
    expect(splitPathQuery('/')).toEqual({ dir: '/', partial: '' });
    expect(splitPathQuery('/abc')).toEqual({ dir: '/', partial: 'abc' });
  });
  it('completes a suggestion into a drillable path', () => {
    expect(completePath('~/projects', 'x')).toBe('~/projects/x/');
    expect(completePath('/', 'x')).toBe('/x/');
  });
  it('filters entries by prefix, case-insensitively', () => {
    const e = [{ name: 'Alpha' }, { name: 'beta' }];
    expect(filterPathEntries(e, 'a')).toEqual([{ name: 'Alpha' }]);
    expect(filterPathEntries(e, '')).toEqual(e);
  });
});

describe('folderMatches', () => {
  it('matches the name or the short path, any case', () => {
    expect(folderMatches('/home/tom/projects/Patch', 'patch')).toBe(true);
    expect(folderMatches('/home/tom/projects/patch', '~/proj')).toBe(true);
    expect(folderMatches('/home/tom/projects/patch', 'garden')).toBe(false);
    expect(folderMatches('/home/tom/projects/patch', '  ')).toBe(true);
  });
});

describe('trimPathQuery', () => {
  it('drops a trailing slash but keeps a bare root', () => {
    expect(trimPathQuery('~/x/')).toBe('~/x');
    expect(trimPathQuery(' /a/b ')).toBe('/a/b');
    expect(trimPathQuery('/')).toBe('/');
    expect(trimPathQuery('~')).toBe('~');
  });
  it('treats leading whitespace before a path as a path', () => {
    expect(isPathQuery('  ~/x')).toBe(true);
  });
});
