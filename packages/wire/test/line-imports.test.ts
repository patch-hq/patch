import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');

describe('the legacy line translator', () => {
  it('is imported by lineOf and nothing else', () => {
    const found = spawnSync(
      'git',
      ['grep', '--untracked', '-lE', "from '[^']*legacyLine(\\.js)?'", '--', '*.ts', '*.tsx'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(found.stdout.split('\n').filter(Boolean)).toEqual(['packages/wire/src/rows/lineOf.ts']);
  });
});
