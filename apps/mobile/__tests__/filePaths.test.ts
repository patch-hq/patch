import { describe, it, expect } from 'vitest';
import { crumbs, formatSize, folderOf, isImagePath, tilde } from '../src/lib/filePaths';
import { FILES, parseSubject, subjectParams } from '../src/lib/workspace';

describe('crumbs', () => {
  it('starts at / and folds the home folder into ~', () => {
    expect(crumbs('/home/tom/projects/bus', '/home/tom')).toEqual([
      { label: '/', path: '/' },
      { label: '~', path: '/home/tom' },
      { label: 'projects', path: '/home/tom/projects' },
      { label: 'bus', path: '/home/tom/projects/bus' },
    ]);
  });
  it('lists every segment outside home, and just / for the root', () => {
    expect(crumbs('/etc/nginx', '/home/tom').map((c) => c.label)).toEqual(['/', 'etc', 'nginx']);
    expect(crumbs('/', '/home/tom')).toEqual([{ label: '/', path: '/' }]);
  });
  it('does not take /home/tomato for home', () => {
    expect(crumbs('/home/tomato', '/home/tom').map((c) => c.label)).toEqual([
      '/',
      'home',
      'tomato',
    ]);
  });
});

describe('tilde and folderOf', () => {
  it('writes home as ~', () => {
    expect(tilde('/home/tom', '/home/tom')).toBe('~');
    expect(tilde('/home/tom/a', '/home/tom')).toBe('~/a');
    expect(tilde('/etc', '/home/tom')).toBe('/etc');
    expect(folderOf('/home/tom/.claude/skills/buy/SKILL.md', '/home/tom')).toBe(
      '~/.claude/skills/buy',
    );
  });
});

describe('formatSize', () => {
  it('reads as a person would say it', () => {
    expect(formatSize(812)).toBe('812 B');
    expect(formatSize(4300)).toBe('4.2 KB');
    expect(formatSize(1024 * 1024 - 1)).toBe('1.0 MB');
  });
});

describe('images and routes', () => {
  it('knows an image by its extension', () => {
    expect(isImagePath('/a/b.PNG')).toBe(true);
    expect(isImagePath('/a/b.ts')).toBe(false);
  });
  it('carries a subject through route params and back', () => {
    for (const subject of [
      FILES,
      { kind: 'chat', chatId: 'c1' },
      { kind: 'newChat', draft: 'd1' },
    ] as const) {
      expect(parseSubject(subjectParams(subject))).toEqual(subject);
    }
  });
  it('refuses params that name no subject', () => {
    expect(() => parseSubject({})).toThrow('Not a workspace subject');
    expect(() => parseSubject({ kind: 'chat' })).toThrow('Not a workspace subject');
  });
});
