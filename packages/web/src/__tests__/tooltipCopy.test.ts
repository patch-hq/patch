import { expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SHORTCUT_TABLE } from '../lib/shortcuts.js';

// How a tooltip is worded is the lint rule patch/tooltip-copy. Which chords exist is only known at run time.
const SRC = resolve(process.cwd(), 'src');

const BOUND_CHORDS = new Set(
  // Alternatives are separated by a spaced slash (`⌘ ↑ / ⌘ ↓`); `⌘ /` is itself a chord.
  SHORTCUT_TABLE.flatMap((row) => row.keys.split(' / ').map((k) => k.replace(/\s+/g, ''))),
);

it('a tooltip names only chords the app has bound', () => {
  const chords = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__'))
    .flatMap((file) =>
      [
        ...readFileSync(join(SRC, file), 'utf8').matchAll(
          /shortcutTitle\(\s*(?:'[^']*'|"[^"]*")\s*,\s*(?:'([^']*)'|"([^"]*)")/g,
        ),
      ].map((m) => ({ file, chord: (m[1] ?? m[2] ?? '').replace(/\s+/g, '') })),
    );
  expect(chords.length).toBeGreaterThan(0);
  expect(chords.filter(({ chord }) => !BOUND_CHORDS.has(chord))).toEqual([]);
});
