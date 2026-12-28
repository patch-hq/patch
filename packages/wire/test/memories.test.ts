// What makes two hosts' memory folders the same memories (spec/02 § Memories).

import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_MEMORY_SCOPE,
  isMemoryFileName,
  memoryProjectKey,
  memoryScope,
  normaliseRemote,
  parseMemoryFile,
  splitMemoryFile,
  withMemoryBody,
} from '../src/memories.js';

const file =
  '---\nname: tests\ndescription: no mocks\ntype: feedback\n---\n\nUse the real database.\n';

describe('a project is named by its repository', () => {
  it('reads every way of writing one remote as the same key', () => {
    const keys = [
      'git@github.com:Org/Repo.git',
      'https://github.com/org/repo',
      'ssh://git@github.com:22/org/repo.git/',
    ].map(normaliseRemote);
    expect(new Set(keys)).toEqual(new Set(['github.com/org/repo']));
  });

  it('falls back to the folder’s own name when there is no usable remote', () => {
    expect(memoryProjectKey(null, '/Users/a/work/my-project')).toBe('my-project');
    expect(memoryProjectKey('not a remote', 'C:\\work\\my-project')).toBe('my-project');
    expect(memoryProjectKey('git@host:o/r.git', '/anywhere')).toBe('host/o/r');
  });
});

describe('a memory file', () => {
  it('gives its frontmatter and body apart, and takes a new body under the same frontmatter', () => {
    expect(parseMemoryFile(file)).toEqual({
      name: 'tests',
      description: 'no mocks',
      memoryType: 'feedback',
    });
    expect(splitMemoryFile(file).body.trim()).toBe('Use the real database.');
    const edited = withMemoryBody(file, 'Changed.\n');
    expect(parseMemoryFile(edited).name).toBe('tests');
    expect(splitMemoryFile(edited).body.trim()).toBe('Changed.');
  });

  it('is account-wide when it is about the user or their feedback, and the project’s otherwise', () => {
    expect(memoryScope('user', 'p')).toBe(ACCOUNT_MEMORY_SCOPE);
    expect(memoryScope('feedback', 'p')).toBe(ACCOUNT_MEMORY_SCOPE);
    expect(memoryScope('project', 'p')).toBe('p');
    expect(memoryScope('', 'p')).toBe('p');
  });

  it('is a markdown file that cannot climb out of its folder or be the index', () => {
    for (const ok of ['a.md', 'feedback_tests.md']) expect(isMemoryFileName(ok)).toBe(true);
    for (const bad of [
      'MEMORY.md',
      '../a.md',
      'a/b.md',
      'a.txt',
      '.hidden.md',
      'a\nb.md',
      'a\0.md',
    ]) {
      expect(isMemoryFileName(bad)).toBe(false);
    }
  });
});
