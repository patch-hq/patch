// Every setting is reachable from somewhere: a row in the Settings definition,
// a name in `patch settings set`, or a deliberate reason it is neither.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SHARED_SETTINGS, SharedSettings } from '@patch/wire';
import { SETTINGS } from '@patch/wire/settings';
import { CLI_SETTINGS } from '../src/commands/settingKeys.js';
import { settingPatch } from '../src/commands/settings.js';

const top = (path: string): string => path.split('.')[0] ?? path;

const RETIRED = new Set<string>([
  'experimentalFeatures',
  'sweepEnabled',
  'sweepIntervalMinutes',
  'autoResumeRateLimit',
  'quietHoursStart',
  'quietHoursEnd',
  'harnessClaudeMdEnabled',
  'harnessBrowserToolsEnabled',
  'sweepMessagesPerChat',
  'sweepPrompt',
  'sweepModel',
  'sweepSpeak',
  'chatNameInterval',
  'linkSummaryPrompt',
  'managerPrompt',
  'managerVoicePrompt',
  'voiceInstructions',
  'voiceGuestPrompt',
  'voiceRelayHandoffAnswer',
  'voiceRelayChatReply',
  'voiceRelayUnprompted',
  'voiceRelayFailure',
  'voiceDirectCallReply',
  'goalGuidance',
  'meetingNowPrompt',
  'meetingNotesPrompt',
  'meetingActionsPrompt',
  'watchCheckInPrompt',
  'questionExpiredPrompt',
  'jobAutonomyPrompt',
  'harnessSystemPrompt',
  'harnessToolsPrompt',
  'toolPromptOverrides',
]);

/** Settings with their own commands or editors, not a single value to set. */
const STRUCTURED = new Set<string>([
  'accountStrategy',
  'backgroundAccount',
  'folderAccounts',
  'filePins',
  'acpAgents',
  'modelEndpoints',
  'providerSettings',
  'promptOverrides',
  'harnessMcpServers',
  'claudeSettingsJson',
  'voiceAgent',
  'voiceTones',
  'voiceProfiles',
  'deviceDictation',
  'backup',
  'harnessSkills',
  'voiceToolGroupsOff',
  'agentToolGroupsOff',
  'directCall',
  'deviceNotifications',
  'introDismissed',
  'guideStepsDismissed',
]);

const described = new Set(
  Object.values(SETTINGS).flatMap((e) => ('path' in e ? [top(e.path)] : [])),
);
const named = new Set([...CLI_SETTINGS.values()].map((e) => top(e.path)));

test('every shared setting is described, named in the CLI, retired or structured', () => {
  const missed = Object.keys(SharedSettings.shape).filter(
    (k) => !described.has(k) && !named.has(k) && !RETIRED.has(k) && !STRUCTURED.has(k),
  );
  assert.deepEqual(missed, []);
});

test('a retired or structured setting is not also live', () => {
  const live = new Set([...described, ...named]);
  assert.deepEqual(
    [...RETIRED, ...STRUCTURED].filter((k) => live.has(k)),
    [],
  );
});

const current = DEFAULT_SHARED_SETTINGS;

test('set validates by the entry kind and writes the whole parent of a nested path', () => {
  assert.deepEqual(settingPatch('auto-job-title', 'off', current).patch, {
    autoJobs: { ...current.autoJobs, title: false },
  });
  assert.throws(() => settingPatch('memory', 'maybe', current), /on\/off/);
  assert.throws(() => settingPatch('call-cost-warn', 'lots', current), /must be/);
  assert.throws(() => settingPatch('permission-mode', 'chaos', current), /is one of/);
  assert.throws(() => settingPatch('nonsense', '1', current), /no setting "nonsense"/);
});
