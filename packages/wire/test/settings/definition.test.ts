import { describe, expect, it } from 'vitest';
import {
  DIRECT_CALL_END_BAND_MAX,
  DIRECT_CALL_END_BAND_MIN,
  DIRECT_CALL_TURN_COMPLETE_MAX,
  DIRECT_CALL_TURN_COMPLETE_MIN,
  DIRECT_CALL_VAD_THRESHOLD_MAX,
  DIRECT_CALL_VAD_THRESHOLD_MIN,
  EXPERIMENTAL_FEATURES,
  PROMPT_CATALOGUE,
  QUESTION_EXPIRY_SECONDS_MAX,
  QUESTION_EXPIRY_SECONDS_MIN,
  STT_LOGPROB_THRESHOLD_MAX,
  STT_NO_SPEECH_THRESHOLD_MAX,
  STT_NO_SPEECH_THRESHOLD_MIN,
  VOICE_START_MESSAGES_MAX,
  VOICE_START_MESSAGES_MIN,
  DEFAULT_SHARED_SETTINGS,
} from '../../src/index.js';
import {
  FLUX_EOT_THRESHOLD_MAX,
  FLUX_EOT_THRESHOLD_MIN,
  FLUX_EOT_TIMEOUT_MS_MAX,
  FLUX_EOT_TIMEOUT_MS_MIN,
} from '../../src/flux.js';
import {
  SETTINGS,
  SETTINGS_GROUPS,
  SETTINGS_PAGES,
  SETTINGS_PAGE_ALIASES,
  isGeneric,
  readValue,
  type NumberEntry,
  type SettingId,
} from '../../src/settings/index.js';
import { limitsAt, schemaAt } from '../../src/settings/schema.js';

const ids = Object.keys(SETTINGS) as SettingId[];
const entries = ids.map((id) => [id, SETTINGS[id]] as const);

// Fields that are no longer settings; nothing may describe them. Another change deletes them from the schema.
const RETIRED = [
  'experimentalFeatures',
  'sweepEnabled',
  'sweepIntervalMinutes',
  'autoResumeRateLimit',
  'quietHoursStart',
  'quietHoursEnd',
  'harnessClaudeMdEnabled',
  'harnessBrowserToolsEnabled',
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
];

describe('the settings definition', () => {
  it('puts every entry on exactly one page', () => {
    const used = SETTINGS_PAGES.flatMap((p) => p.sections.flatMap((s) => s.entries));
    expect([...new Set(used)].sort()).toEqual([...ids].sort());
    expect(used).toHaveLength(new Set(used).size);
  });

  it('has unique pages, in known groups, and aliases that land on a page', () => {
    const pageIds = SETTINGS_PAGES.map((p) => p.id);
    expect(new Set(pageIds).size).toBe(pageIds.length);
    for (const p of SETTINGS_PAGES) expect(SETTINGS_GROUPS).toContain(p.group);
    for (const target of Object.values(SETTINGS_PAGE_ALIASES)) expect(pageIds).toContain(target);
  });

  it('writes only keys the schema has', () => {
    for (const [id, entry] of entries) {
      if (isGeneric(entry)) expect(() => schemaAt(entry.path), id).not.toThrow();
    }
  });

  it('reads a value for every entry from the default settings', () => {
    for (const [id, entry] of entries) {
      if (isGeneric(entry)) {
        expect(readValue(entry, DEFAULT_SHARED_SETTINGS), id).not.toBeUndefined();
      }
    }
  });

  it('offers only values the schema accepts', () => {
    for (const [id, entry] of entries) {
      if (entry.kind === 'choice' && typeof entry.options !== 'function') {
        for (const o of entry.options) {
          expect(schemaAt(entry.path).safeParse(o.value).success, `${id} ${String(o.value)}`).toBe(
            true,
          );
        }
      }
      if (entry.kind === 'number' && entry.off !== undefined) {
        expect(schemaAt(entry.path).safeParse(entry.off.value).success, id).toBe(true);
      }
    }
  });

  it('names only prompts in the catalogue', () => {
    for (const [id, entry] of entries) {
      if (entry.kind === 'prompt') expect(PROMPT_CATALOGUE.has(entry.promptId), id).toBe(true);
    }
  });

  it('describes no retired field', () => {
    const touched = entries.flatMap(([, e]) => (isGeneric(e) ? [e.path.split('.')[0]!] : []));
    for (const field of RETIRED) expect(touched).not.toContain(field);
    for (const [, e] of entries) {
      if (e.kind === 'prompt') expect(RETIRED).not.toContain(e.promptId);
    }
  });

  it('has one switch for each experimental feature', () => {
    const keys = entries.flatMap(([id, e]) =>
      id.startsWith('experimental-') && e.kind === 'toggle' ? [e.path] : [],
    );
    expect(keys.sort()).toEqual(EXPERIMENTAL_FEATURES.map((f) => f.key).sort());
  });
});

describe('number bounds', () => {
  const num = (id: SettingId): NumberEntry => SETTINGS[id] as NumberEntry;
  const bounds: [SettingId, number | undefined, number | undefined][] = [
    ['question-expiry-seconds', QUESTION_EXPIRY_SECONDS_MIN, QUESTION_EXPIRY_SECONDS_MAX],
    ['voice-start-messages', VOICE_START_MESSAGES_MIN, VOICE_START_MESSAGES_MAX],
    ['direct-vad-threshold', DIRECT_CALL_VAD_THRESHOLD_MIN, DIRECT_CALL_VAD_THRESHOLD_MAX],
    ['direct-end-band', DIRECT_CALL_END_BAND_MIN, DIRECT_CALL_END_BAND_MAX],
    ['direct-turn-complete', DIRECT_CALL_TURN_COMPLETE_MIN, DIRECT_CALL_TURN_COMPLETE_MAX],
    ['stt-no-speech', STT_NO_SPEECH_THRESHOLD_MIN, STT_NO_SPEECH_THRESHOLD_MAX],
    ['stt-logprob', undefined, STT_LOGPROB_THRESHOLD_MAX],
    ['flux-eot-threshold', FLUX_EOT_THRESHOLD_MIN, FLUX_EOT_THRESHOLD_MAX],
    ['flux-eot-timeout', FLUX_EOT_TIMEOUT_MS_MIN, FLUX_EOT_TIMEOUT_MS_MAX],
  ];

  it.each(bounds)('%s takes the wire constants', (id, min, max) => {
    expect(num(id).min).toBe(min);
    expect(num(id).max).toBe(max);
  });

  it('never allows more than the schema does', () => {
    for (const [id, entry] of entries) {
      if (entry.kind !== 'number') continue;
      const limits = limitsAt(entry.path);
      if (limits.min !== undefined) expect(entry.min, id).toBeGreaterThanOrEqual(limits.min);
      if (limits.max !== undefined) expect(entry.max, id).toBeLessThanOrEqual(limits.max);
      expect(entry.integer, id).toBe(limits.integer);
    }
  });
});
