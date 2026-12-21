// Logic that both surfaces need lives in this package once. These names have an owner here, so
// neither the web app nor the phone app may define or re-export its own copy: a second copy is
// how the two drift apart (the phone's delegate transcript went stale that way).

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(process.cwd(), '../..');
const SURFACES = [join(ROOT, 'packages/web/src'), join(ROOT, 'apps/mobile/src')];

/** Names @patch/client exports, with the module that owns each. */
const OWNED: Record<string, string> = {
  relativeTime: 'lib/relativeTime',
  formatDuration: 'lib/duration',
  connectionBanner: 'lib/connectionBanner',
  BLOCKING_ATTEMPT_THRESHOLD: 'lib/diagnosticsView',
  diagnosticsHeadline: 'lib/diagnosticsView',
  useChatLookup: 'lib/useChatLookup',
  continuationChange: 'lib/continuation',
  chatsInProject: 'lib/snooze',
  parseCustomSnooze: 'lib/snooze',
  SNOOZE_TITLES: 'lib/snooze',
  TOAST_TTL_MS: 'lib/toastClock',
  TOAST_STACK_MAX: 'lib/toastClock',
  timerRowView: 'lib/timerView',
  useDelegateHistory: 'lib/useDelegateHistory',
  groupModelsByProvider: 'lib/modelGroups',
  useQuestionCountdown: 'lib/questionCountdown',
  samePosition: 'lib/viewPosition',
  positionTarget: 'lib/viewPosition',
  VIEW_POSITION_DEBOUNCE_MS: 'lib/viewPosition',
  agentMessageLabel: 'lib/agentMessage',
  toastAction: 'lib/toastClock',
  handoffStateLabel: 'lib/handoffState',
  splitLiveWords: 'lib/dictationText',
  insertDictation: 'lib/dictationText',
  plainSpeech: 'lib/plainSpeech',
  pastedTextName: 'lib/pastedText',
  permissionModeLabel: 'lib/permissionModeLabel',
  sinceLabel: 'lib/hostLabels',
  platformLabel: 'lib/hostLabels',
  archLabel: 'lib/hostLabels',
  PLATFORM_LABEL: 'lib/hostLabels',
  detectSaveConflict: 'lib/saveConflict',
  numberAt: 'lib/settingsText',
  reachLine: 'lib/settingsText',
  sliderText: 'lib/settingsText',
  matchLevelOf: 'lib/settingsText',
  MATCH_LEVELS: 'lib/settingsText',
  MatchLevel: 'lib/settingsText',
  useVoiceCatalog: 'lib/voiceCatalog',
  useTtsVoices: 'lib/voiceCatalog',
  directLineOf: 'lib/directCallLine',
  announceDirectCall: 'lib/directCallLine',
  reportDirectReading: 'lib/directCallLine',
  useSettled: 'lib/useSettled',
  ROW_SETTLE_MS: 'lib/useSettled',
};

/** Old per-surface names that were folded into the owners above; they must not come back. */
const RETIRED = [
  'sizeLabel',
  'useSettledBadge',
  'useSettledPreview',
  'reportReading',
  'announce',
  'clockLeft',
  'groupByProvider',
  'newestFirst',
  'samePlace',
  'COUNTDOWN_TICK_MS',
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') ? [path] : [];
  });
}

function copiesOf(names: string[]): string[] {
  const alt = names.join('|');
  const define = new RegExp(
    `\\b(?:function|const|let|var|class|interface|type|enum)\\s+(${alt})\\b`,
  );
  const reexport = new RegExp(`\\bexport\\s*(?:type\\s*)?\\{[^}]*\\b(${alt})\\b[^}]*\\}\\s*from`);
  const found: string[] = [];
  for (const file of SURFACES.flatMap(sources)) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const name = (define.exec(line) ?? reexport.exec(line))?.[1];
        if (name !== undefined) found.push(`${relative(ROOT, file)}:${i + 1} ${name}`);
      });
  }
  return found;
}

describe('shared logic has one owner', () => {
  it('neither surface defines or re-exports a name @patch/client owns', () => {
    expect(copiesOf(Object.keys(OWNED))).toEqual([]);
  });

  it('the names folded into the owners have not come back', () => {
    expect(copiesOf(RETIRED)).toEqual([]);
  });

  it('every owned name is exported by @patch/client', async () => {
    const client = (await import('../src/index.js')) as Record<string, unknown>;
    expect(Object.keys(OWNED).filter((n) => !(n in client))).toEqual([]);
  });
});
