import { describe, expect, it } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, SharedSettings } from '../../src/index.js';
import {
  SETTINGS,
  appliesTo,
  choiceOptions,
  describeChange,
  describeValue,
  entriesOf,
  hintOf,
  readPath,
  settingsPage,
  settingsPagesFor,
  validateNumber,
  validateText,
  validateTime,
  writePath,
  type ChoiceEntry,
  type NumberEntry,
  type TextEntry,
  type TimeEntry,
} from '../../src/settings/index.js';

const base = DEFAULT_SHARED_SETTINGS;
const with_ = (patch: Partial<SharedSettings>): SharedSettings => ({ ...base, ...patch });
const idsOf = (page: string, platform: Parameters<typeof entriesOf>[1], s = base): string[] =>
  entriesOf(page, platform, s).flatMap((sec) => sec.entries.map((e) => e.id));

describe('platforms', () => {
  it('shows an unrestricted row everywhere, and a web row in the desktop app', () => {
    expect(appliesTo({}, 'phone')).toBe(true);
    expect(appliesTo({ platforms: ['web'] }, 'desktop')).toBe(true);
    expect(appliesTo({ platforms: ['desktop'] }, 'web')).toBe(false);
    expect(appliesTo({ platforms: ['phone'] }, 'web')).toBe(false);
  });
});

describe('pages', () => {
  it('hides a page behind its experimental switch', () => {
    const names = (s: SharedSettings): string[] => settingsPagesFor('web', s).map((p) => p.id);
    expect(names(base)).not.toContain('manager');
    expect(names(with_({ experimentalManager: true }))).toContain('manager');
  });

  it('keeps a page to its platform', () => {
    expect(settingsPagesFor('web', base).map((p) => p.id)).toContain('shortcuts');
    expect(settingsPagesFor('phone', base).map((p) => p.id)).not.toContain('shortcuts');
  });

  it('follows an alias', () => {
    expect(settingsPage('usage')?.id).toBe('providers');
    expect(settingsPage('nope')).toBeUndefined();
  });

  it('lists the rows an app shows, dropping empty sections', () => {
    expect(idsOf('server', 'web')).toContain('server-move');
    expect(idsOf('server', 'phone')).toContain('server-move');
    expect(idsOf('server', 'phone')).not.toContain('server-connection');
    expect(entriesOf('devices', 'phone', base).every((s) => s.entries.length > 0)).toBe(true);
    expect(() => entriesOf('nope', 'web', base)).toThrow('no page called nope');
  });

  it('shows a row only while its condition holds', () => {
    expect(idsOf('voice', 'web', with_({ callMode: 'proxy' }))).toContain('voice-start-messages');
    expect(idsOf('voice', 'web', with_({ callMode: 'direct' }))).not.toContain(
      'voice-start-messages',
    );
    expect(idsOf('voice', 'web', with_({ callCostAutoStop: true }))).toContain(
      'call-cost-stop-usd',
    );
    expect(idsOf('voice', 'web', base)).not.toContain('call-cost-stop-usd');
  });
});

describe('reading and writing paths', () => {
  it('reads nested and missing paths', () => {
    expect(readPath(base, 'autoJobs.title')).toBe(base.autoJobs.title);
    expect(readPath(base, 'directCallVadThreshold')).toBeUndefined();
  });

  it('writes a top-level key as itself', () => {
    expect(writePath(base, 'questionExpiry', true)).toEqual({ questionExpiry: true });
  });

  it('writes a nested key as its whole parent', () => {
    expect(writePath(base, 'autoJobs.sendBackSummary', true)).toEqual({
      autoJobs: { ...base.autoJobs, sendBackSummary: true },
    });
    const identity = writePath(base, 'agentIdentity.name', 'Ada').agentIdentity;
    expect(identity).toEqual({ ...base.agentIdentity, name: 'Ada' });
  });

  it('reads an absent key at its default', () => {
    const entry = SETTINGS['direct-vad-threshold'];
    expect(entry.kind === 'number' && entry.default).toBe(0.7);
  });
});

describe('archived-session-history-days', () => {
  const entry = SETTINGS['archived-session-history-days'] as NumberEntry;

  it('is Forever (0) by default and accepts 1 to 3650 days', () => {
    expect(entry.default).toBe(0);
    expect(entry.off).toEqual({ value: 0, label: 'Forever' });
    expect(validateNumber(entry, '0')).toEqual({ ok: true, value: 0 });
    expect(validateNumber(entry, '1')).toEqual({ ok: true, value: 1 });
    expect(validateNumber(entry, '3650')).toEqual({ ok: true, value: 3650 });
    expect(validateNumber(entry, '3651').ok).toBe(false);
    expect(validateNumber(entry, '-1').ok).toBe(false);
    expect(describeValue(entry, with_({ archivedSessionHistoryDays: 0 }))).toBe('Forever');
  });

  it('sits in the Cleanup group beside the session-history row', () => {
    expect(
      entriesOf('chats', 'web', base)
        .find((sec) => sec.title === 'Cleanup')
        ?.entries.map((e) => e.id),
    ).toEqual(['archived-session-history-days', 'session-history']);
  });

  it('is part of the shared settings, off by default, and bounded', () => {
    expect(DEFAULT_SHARED_SETTINGS.archivedSessionHistoryDays).toBe(0);
    const base = { ...DEFAULT_SHARED_SETTINGS };
    expect(SharedSettings.safeParse({ ...base, archivedSessionHistoryDays: 3651 }).success).toBe(
      false,
    );
    expect(SharedSettings.safeParse({ ...base, archivedSessionHistoryDays: 1.5 }).success).toBe(
      false,
    );
    expect(SharedSettings.safeParse({ ...base, archivedSessionHistoryDays: 30 }).success).toBe(
      true,
    );
  });
});

describe('validateNumber', () => {
  const seconds = SETTINGS['question-expiry-seconds'] as NumberEntry;
  const threshold = SETTINGS['direct-vad-threshold'] as NumberEntry;
  const cleanup = SETTINGS['archived-session-history-days'] as NumberEntry;
  const logprob = SETTINGS['stt-logprob'] as NumberEntry;
  const atLeastOne = { ...seconds, min: 1, max: undefined } as NumberEntry;

  it('accepts a value in range', () => {
    expect(validateNumber(seconds, ' 600 ')).toEqual({ ok: true, value: 600 });
    expect(validateNumber(threshold, '0.55')).toEqual({ ok: true, value: 0.55 });
  });

  it('says whole number only for integer entries', () => {
    expect(validateNumber(seconds, '1')).toEqual({
      ok: false,
      message: 'Expire after must be a whole number from 5 to 3600',
    });
    expect(validateNumber(seconds, '10.5').ok).toBe(false);
    expect(validateNumber(threshold, '2')).toEqual({
      ok: false,
      message: 'Speech sensitivity threshold must be a number from 0 to 1',
    });
  });

  it('words a one-sided range', () => {
    expect(validateNumber(logprob, '1')).toEqual({
      ok: false,
      message: 'Word confidence must be a number of at most 0',
    });
    expect(validateNumber(atLeastOne, '0')).toEqual({
      ok: false,
      message: 'Expire after must be a whole number of at least 1',
    });
  });

  it('refuses empty and non-numeric text', () => {
    expect(validateNumber(seconds, '').ok).toBe(false);
    expect(validateNumber(seconds, 'abc').ok).toBe(false);
  });

  it('always allows the off value', () => {
    expect(validateNumber(cleanup, '0')).toEqual({ ok: true, value: 0 });
    expect(validateNumber(cleanup, '-1').ok).toBe(false);
  });

  it('words a number with no range at all', () => {
    const open = { ...threshold, min: undefined, max: undefined } as NumberEntry;
    expect(validateNumber(open, 'x')).toEqual({
      ok: false,
      message: 'Speech sensitivity threshold must be a number',
    });
  });
});

describe('validateText and validateTime', () => {
  const name = SETTINGS['identity-name'] as TextEntry;
  const operator = SETTINGS['identity-operator'] as TextEntry;
  const at = SETTINGS['rotation-time'] as TimeEntry;

  it('trims, and refuses empty text where the schema does', () => {
    expect(validateText(name, '  Ada ')).toEqual({ ok: true, value: 'Ada' });
    expect(validateText(name, '  ').ok).toBe(false);
    expect(validateText(operator, '')).toEqual({ ok: true, value: '' });
  });

  it('refuses text past its length', () => {
    expect(validateText(name, 'x'.repeat(81))).toEqual({
      ok: false,
      message: 'Name must be at most 80 characters',
    });
  });

  it('accepts HH:MM only', () => {
    expect(validateTime(at, '07:30')).toEqual({ ok: true, value: '07:30' });
    expect(validateTime(at, '7:30')).toEqual({
      ok: false,
      message: 'At must be a time like 07:30',
    });
    expect(validateTime(at, '24:00').ok).toBe(false);
  });
});

describe('describeValue', () => {
  it('reads each kind', () => {
    expect(describeValue(SETTINGS['question-expiry-toggle'], with_({ questionExpiry: true }))).toBe(
      'On',
    );
    expect(
      describeValue(SETTINGS['question-expiry-seconds'], with_({ questionExpirySeconds: 60 })),
    ).toBe('60 seconds');
    expect(describeValue(SETTINGS['manager-wake-mode'], with_({ managerWake: 'each' }))).toBe(
      'Each one',
    );
    expect(describeValue(SETTINGS['rotation-time'], with_({ rotationTime: '03:00' }))).toBe(
      '03:00',
    );
    expect(
      describeValue(
        SETTINGS['identity-operator'],
        with_({ agentIdentity: { ...base.agentIdentity, operator: '' } }),
      ),
    ).toBe('Not set');
    expect(describeValue(SETTINGS['voice-start-messages'], base)).toMatch(/messages$/);
  });

  it('has nothing to say for links and custom rows', () => {
    expect(describeValue(SETTINGS['prompt:job.autonomy'], base)).toBeNull();
    expect(describeValue(SETTINGS['hosts-list'], base)).toBeNull();
  });
});

describe('choices and hints', () => {
  it('shows a saved value that is not an option, as it is', () => {
    const interval = SETTINGS['manager-wake-interval'] as ChoiceEntry;
    const options = choiceOptions(interval, with_({ managerWakeIntervalMinutes: 45 }));
    expect(options.at(-1)).toEqual({ value: 45, label: '45' });
    expect(choiceOptions(interval, with_({ managerWakeIntervalMinutes: 30 }))).toHaveLength(
      options.length - 1,
    );
  });

  it('computes a hint from the settings', () => {
    const pause = SETTINGS['dictation-pause'];
    expect(hintOf(pause, with_({ dictationTurnDetection: false }))).toBeNull();
    expect(hintOf(pause, with_({ dictationTurnDetection: true }))).toMatch(/backstop/);
    expect(hintOf(SETTINGS['default-model'], base)).toBeNull();
  });

  it('lists the time zones, adding the saved one', () => {
    const zone = SETTINGS['timezone-select'] as ChoiceEntry;
    const options = choiceOptions(zone, with_({ timezone: 'Europe/London' }));
    expect(options.some((o) => o.value === 'Europe/London')).toBe(true);
  });
});

describe('describeChange', () => {
  it('names the rows that change, and only those', () => {
    const now = with_({});
    expect(describeChange('outsideContent', 'settings', now)).toEqual([
      { label: 'Work started by webhooks', value: 'Use my settings' },
    ]);
    expect(
      describeChange('agentAccess', { ...now.agentAccess, accounts: 'allow', patch: 'off' }, now),
    ).toEqual([
      { label: 'Control Patch', value: 'Off' },
      { label: 'Change accounts, keys and devices', value: 'Allow' },
    ]);
  });

  it('says nothing of a write its rows do not show the whole of', () => {
    const now = with_({});
    expect(describeChange('permissionModes', { claude: 'auto' }, now)).toEqual([]);
    expect(
      describeChange('agentAccess', { ...now.agentAccess, patch: 'off', other: 'x' }, now),
    ).toEqual([]);
  });
});
