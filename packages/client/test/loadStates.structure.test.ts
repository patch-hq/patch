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

// A screen that fetches reads its failure through the one owner too. These are the screens that still hold a
// read's failure themselves, each with its reason. The list only gets shorter: a new screen that fetches goes
// through `useQueryView` / `LoadState` / `useScreenLoad` / `useLoad`, not onto this list.
const OWNED =
  /useQueryView|LoadState|useLoadView|useLoad\(|useScreenLoad|usePushWait|NotLoaded|LoadNote/;

const OWN_FAILURE = new Set([
  // Settings rows that name their own refusal beside a Retry, inside the gate that has waited for the account.
  'packages/web/src/routes/settings/ServerRows.tsx',
  'packages/web/src/routes/settings/UpdatesRows.tsx',
  'packages/web/src/routes/settings/BugReportsRows.tsx',
  'packages/web/src/routes/settings/ReportProblemGroups.tsx',
  'packages/web/src/routes/settings/ComputerUseGroups.tsx',
  'packages/web/src/routes/settings/ThisMacInstall.tsx',
  // An action's own result (a code minted, a move started, a host added): not a read of something shown.
  'packages/web/src/components/AddMachine.tsx',
  'packages/web/src/components/LinkDeviceQr.tsx',
  'packages/web/src/components/PairingCode.tsx',
  'packages/web/src/routes/settings/move/MoveChoose.tsx',
  'packages/web/src/components/ArtifactShare.tsx',
  // A card in the transcript: it says what it could not read and its click still opens the thing.
  'packages/web/src/components/ViewCard.tsx',
  'packages/web/src/chat/timeline/WebhookSubscriptionCard.tsx',
  'packages/web/src/chat/timeline/messageParts.tsx',
  // Background reads that draw nothing of their own (counts, menus, the shell's own queries).
  'packages/web/src/AppShell.tsx',
  'packages/web/src/lib/sectionCounts.ts',
  'packages/web/src/components/composer/useSkillMenu.ts',
  // A type-ahead folder list: each keystroke is a new ask.
  'packages/web/src/components/FolderPicker.tsx',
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
