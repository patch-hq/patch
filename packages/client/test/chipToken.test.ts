// spec/14 § Skill autocomplete — `/` opens anywhere a word starts, and a
// completed token becomes a chip (Patch Updates: "patch skill becomes a chip
// anywhere in the composer, with preview").

import { describe, it, expect } from 'vitest';
import {
  activeFileToken,
  chipEndingAt,
  fileToken,
  findChipTokens,
  skillLabel,
  spliceCompletion,
} from '../src/lib/chipToken.js';

describe('findChipTokens', () => {
  const known = new Set(['plant', 'clear']);

  it('finds a chip at the start of the message', () => {
    expect(findChipTokens('/plant is nice', known)).toEqual([
      { start: 0, end: 6, kind: 'skill', name: 'plant' },
    ]);
  });

  it('finds a chip mid-message', () => {
    expect(findChipTokens('please run /plant now', known)).toEqual([
      { start: 11, end: 17, kind: 'skill', name: 'plant' },
    ]);
  });

  it('finds two adjacent chips separated by one space', () => {
    expect(findChipTokens('/plant /clear done', known)).toEqual([
      { start: 0, end: 6, kind: 'skill', name: 'plant' },
      { start: 7, end: 13, kind: 'skill', name: 'clear' },
    ]);
  });

  it('does not chip a name that is not in the known set', () => {
    expect(findChipTokens('/nope here', known)).toEqual([]);
  });

  it('does not chip a token with nothing after it yet (still being typed)', () => {
    expect(findChipTokens('/plant', known)).toEqual([]);
  });

  it('does not chip a slash that does not begin a word', () => {
    expect(findChipTokens('a/plant b', known)).toEqual([]);
  });

  it('recognises a newline as closing the token too', () => {
    expect(findChipTokens('/plant\nmore', known)).toEqual([
      { start: 0, end: 6, kind: 'skill', name: 'plant' },
    ]);
  });
});

describe('chipEndingAt', () => {
  const known = new Set(['plant']);

  it('finds the chip immediately before the cursor', () => {
    expect(chipEndingAt('/plant ', 7, known)).toMatchObject({ start: 0 });
  });

  it('finds it mid-message', () => {
    expect(chipEndingAt('run /plant ', 11, known)).toMatchObject({ start: 4 });
  });

  it('is null when the cursor is not right after a closed chip', () => {
    expect(chipEndingAt('/plant', 6, known)).toBeNull(); // no trailing space yet
    expect(chipEndingAt('/plant more', 11, known)).toBeNull(); // cursor past the chip
  });

  it('is null for an unrecognised name', () => {
    expect(chipEndingAt('/nope ', 6, known)).toBeNull();
  });
});

describe('spliceCompletion', () => {
  it('replaces the active token at the start of the message', () => {
    expect(spliceCompletion('/pl', 0, 3, '/plant')).toEqual({ text: '/plant ', cursor: 7 });
  });

  it('replaces a mid-message token, keeping the text before and after it', () => {
    expect(spliceCompletion('please /pl now', 7, 10, '/plant')).toEqual({
      text: 'please /plant  now',
      cursor: 14,
    });
  });
});

describe('skillLabel (spec/14 § Skill chips in sent messages)', () => {
  it('turns a skill name into words with a capital first letter', () => {
    expect(skillLabel('process-bits')).toBe('Process bits');
    expect(skillLabel('plant')).toBe('Plant');
    expect(skillLabel('new_feature')).toBe('New feature');
    expect(skillLabel('pipeline-1-spec-check')).toBe('Pipeline 1 spec check');
  });
  it('keeps capitals the name already has', () => {
    expect(skillLabel('read-PDF')).toBe('Read PDF');
  });
});

describe('file tokens (spec/14 § File references)', () => {
  const none = new Set<string>();
  const only = (text: string) => findChipTokens(text, none).map((c) => c.kind === 'file' && c.path);

  it('finds a quoted path wherever it begins a word, closed by its quote', () => {
    expect(findChipTokens('fix @"src/a b.ts", then', none)).toEqual([
      { start: 4, end: 17, kind: 'file', path: 'src/a b.ts' },
    ]);
    expect(only('@"a.ts" @"docs/"')).toEqual(['a.ts', 'docs/']);
  });

  it('never takes a name, a package or an address typed by hand for a file', () => {
    expect(only('@tom see @patch/wire or @README.md, me@"x".com, @"" and @"open')).toEqual([]);
  });

  it.each([
    'a.ts',
    'my file.md',
    'say "hi".txt',
    'back\\slash',
    'app/(tabs)/[id].tsx',
    'café/日.md',
  ])('gives back the path it was made from: %s', (path) =>
    expect(only(`see ${fileToken(path)} now`)).toEqual([path]),
  );

  it('does not read a skill out of a path', () => {
    expect(findChipTokens('@"a /plant b"', new Set(['plant']))).toHaveLength(1);
  });

  it('removes a file whole from its quote or the space after it', () => {
    expect(chipEndingAt('@"a.ts" ', 8, none)).toMatchObject({ start: 0 });
    expect(chipEndingAt('@"a.ts"', 7, none)).toMatchObject({ start: 0 });
    expect(chipEndingAt('@"a.ts" x', 9, none)).toBeNull();
  });

  it('is being typed until it is a chip', () => {
    const at = (text: string, cursor: number) =>
      activeFileToken(text, cursor, findChipTokens(text, none));
    expect(at('see @hea', 8)).toEqual({ start: 4, query: 'hea' });
    expect(at('@"src/a.ts" ', 5)).toBeNull();
    expect(at('me@home', 7)).toBeNull();
  });

  it('copes with a long draft', () => {
    expect(only('word @"src/some/file.ts" '.repeat(20_000))).toHaveLength(20_000);
  });
});
