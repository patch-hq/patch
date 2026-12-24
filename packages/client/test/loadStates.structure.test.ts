// A screen that fetches says "Loading…" through the one owner (`loadView`: `waitWords`, `LoadState`, `NotLoaded`),
// so it has the same four states as every other. A screen that writes the word itself has its own loading state,
// which is how one of them ended up spinning for ever with no connection.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(process.cwd(), '../..');
const SURFACES = [
  join(ROOT, 'packages/web/src'),
  join(ROOT, 'apps/mobile/src'),
  join(ROOT, 'apps/mobile/app'),
];

/** Files that may write the word: the owners' own renderers, and screens left for a reason. */
const ALLOWED = new Set([
  'packages/web/src/components/LoadState.tsx',
  'apps/mobile/src/components/NotLoaded.tsx',
  // A type-ahead folder list: each keystroke is a new ask, and it shows only the ask in flight.
  'packages/web/src/components/FolderPicker.tsx',
  // Recordings and dictation are another branch's.
  'packages/web/src/routes/settings/DictationRows.tsx',
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') walk(path, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

describe('loading states', () => {
  it('are worded by the one owner, not by each screen', () => {
    const own = SURFACES.flatMap((dir) => walk(dir))
      .filter((file) => /['">`]Loading…['"<`]/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
      .filter((file) => !ALLOWED.has(file));
    expect(own).toEqual([]);
  });
});
