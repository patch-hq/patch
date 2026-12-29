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

/** Files that may write the word: the owners' own renderers. */
const ALLOWED = new Set([
  'packages/web/src/components/LoadState.tsx',
  'apps/mobile/src/components/NotLoaded.tsx',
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

// A screen that fetches reads its failure through the one owner too. These are the screens that still hold a
// read's failure themselves, each with its reason. The list only gets shorter: a new screen that fetches goes
// through `useQueryView` / `LoadState` / `useScreenLoad` / `useLoad`, not onto this list.
const OWNED =
  /useQueryView|LoadState|useLoadView|useRetryView|useLoad\(|useScreenLoad|usePushWait|NotLoaded|LoadNote/;

const OWN_FAILURE = new Set([
  // The desktop app's own answer, never the network's.
  'packages/web/src/routes/settings/ThisMacInstall.tsx',
  // An action's own result: not a read of something shown.
  'packages/web/src/components/ArtifactShare.tsx',
  // A card in the transcript: it says what it could not read and its click still opens the thing.
  'packages/web/src/components/ViewCard.tsx',
  'packages/web/src/chat/timeline/messageParts.tsx',
  // Background reads that draw nothing of their own (counts, menus, the shell's own queries).
  'packages/web/src/AppShell.tsx',
  'packages/web/src/lib/sectionCounts.ts',
  'packages/web/src/components/composer/useSkillMenu.ts',
]);

describe('reads through react-query', () => {
  it('say their failure through the one owner, or are listed above with a reason', () => {
    const own = SURFACES.flatMap((dir) => walk(dir))
      .filter((file) => {
        const text = readFileSync(file, 'utf8');
        return (
          /\buse(Infinite)?Query\(/.test(text) &&
          /\b(error|isError)\b/.test(text) &&
          !OWNED.test(text)
        );
      })
      .map((file) => relative(ROOT, file))
      .filter((file) => !OWN_FAILURE.has(file));
    expect(own).toEqual([]);
  });

  it('lists only screens that still hold their own failure', () => {
    const stale = [...OWN_FAILURE].filter((file) =>
      OWNED.test(readFileSync(join(ROOT, file), 'utf8')),
    );
    expect(stale).toEqual([]);
  });
});

// react-query's `refetch` joins an ask already out while there is nothing to show, so a Retry wired to it does
// nothing on a stuck load. Retry goes through `useQueryView`, which replaces the ask.
describe('Retry', () => {
  it("is never react-query's own refetch", () => {
    const joined = walk(join(ROOT, 'packages/web/src'))
      .filter((file) =>
        /(onClick|onRetry|retry)[=:]\s*\{?\(\) => (void )?(\w+\.)?refetch\(\)/.test(
          readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => relative(ROOT, file));
    expect(joined).toEqual([]);
  });

  it('belongs to the view it is shown with, so pressing it starts loading again', () => {
    const own = SURFACES.flatMap((dir) => walk(dir))
      .filter((file) => {
        const text = readFileSync(file, 'utf8');
        return /\buseLoadView\(/.test(text) && /onRetry=/.test(text);
      })
      .map((file) => relative(ROOT, file))
      .filter((file) => file !== 'apps/mobile/src/components/settings/AgentIdentitySection.tsx');
    expect(own).toEqual([]);
  });
});
