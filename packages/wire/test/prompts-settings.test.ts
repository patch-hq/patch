import { describe, expect, it } from 'vitest';
import {
  ChatContextEvent,
  ContextManifest,
  DEFAULT_SHARED_SETTINGS,
  EVENT_SCHEMAS,
  LEGACY_PROMPT_FIELDS,
  PROMPT_CATALOGUE,
  PROMPT_ENTRIES,
  PROMPT_GROUPS,
  PromptOverride,
  SharedSettings,
  SharedSettingsPatch,
  WireEvent,
  legacyFieldForPrompt,
} from '../src/index.js';
import { goldenKeys, goldenPrompt } from './golden/index.js';

const override = { text: 'Be brief.', baseHash: 'abc', editedAt: 1_700_000_000_000 };

describe('promptOverrides in the shared settings', () => {
  it('defaults to none, so a snapshot from an older server still parses', () => {
    const { promptOverrides: _p, ...older } = DEFAULT_SHARED_SETTINGS;
    const parsed = SharedSettings.parse(older);
    expect(parsed.promptOverrides).toEqual({});
    expect(DEFAULT_SHARED_SETTINGS.promptOverrides).toEqual({});
  });

  it('keeps an override by id', () => {
    const parsed = SharedSettings.parse({
      ...DEFAULT_SHARED_SETTINGS,
      promptOverrides: { 'goal.judge.core': override },
    });
    expect(parsed.promptOverrides['goal.judge.core']).toEqual(override);
  });

  it('refuses an override with a missing hash, an extra key or a negative time', () => {
    expect(PromptOverride.safeParse({ text: 'x', editedAt: 1 }).success).toBe(false);
    expect(PromptOverride.safeParse({ ...override, extra: 1 }).success).toBe(false);
    expect(PromptOverride.safeParse({ ...override, editedAt: -1 }).success).toBe(false);
    expect(PromptOverride.safeParse({ ...override, text: '' }).success).toBe(true);
  });
});

describe('the promptOverrides patch', () => {
  it('is optional like every other field', () => {
    expect(SharedSettingsPatch.parse({})).toEqual({});
  });

  it('carries a merge by id: an override sets, null deletes', () => {
    const patch = SharedSettingsPatch.parse({
      promptOverrides: { 'goal.judge.core': override, 'note.goal-set': null },
    });
    expect(patch.promptOverrides).toEqual({ 'goal.judge.core': override, 'note.goal-set': null });
  });

  it('still takes any other setting alone, and stays strict', () => {
    expect(SharedSettingsPatch.parse({ goalGuidance: 'x' })).toEqual({ goalGuidance: 'x' });
    expect(SharedSettingsPatch.safeParse({ nonsense: 1 }).success).toBe(false);
  });
});

describe('LEGACY_PROMPT_FIELDS', () => {
  it('covers the twenty settings that held a prompt', () => {
    expect(LEGACY_PROMPT_FIELDS.map((f) => f.field).sort()).toEqual(
      [
        'goalGuidance',
        'harnessSystemPrompt',
        'harnessToolsPrompt',
        'jobAutonomyPrompt',
        'linkSummaryPrompt',
        'managerPrompt',
        'managerVoicePrompt',
        'meetingActionsPrompt',
        'meetingNotesPrompt',
        'meetingNowPrompt',
        'questionExpiredPrompt',
        'toolPromptOverrides',
        'voiceDirectCallReply',
        'voiceGuestPrompt',
        'voiceInstructions',
        'voiceRelayChatReply',
        'voiceRelayFailure',
        'voiceRelayHandoffAnswer',
        'voiceRelayUnprompted',
        'watchCheckInPrompt',
      ].sort(),
    );
  });

  it('names every field once and every id once', () => {
    const fields = LEGACY_PROMPT_FIELDS.map((f) => f.field);
    expect(new Set(fields).size).toBe(fields.length);
    const ids = LEGACY_PROMPT_FIELDS.map((f) => (f.kind === 'record' ? f.idPrefix : f.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('holds, for a text field, exactly the value the settings default to', () => {
    for (const f of LEGACY_PROMPT_FIELDS) {
      if (f.kind === 'text') expect(DEFAULT_SHARED_SETTINGS[f.field], f.field).toBe(f.defaultText);
    }
    const nullable = LEGACY_PROMPT_FIELDS.find((f) => f.kind === 'nullable');
    expect(DEFAULT_SHARED_SETTINGS[nullable!.field]).toBeNull();
    const record = LEGACY_PROMPT_FIELDS.find((f) => f.kind === 'record');
    expect(DEFAULT_SHARED_SETTINGS[record!.field]).toEqual({});
  });

  it('keys each non-empty default to a golden prompt with the same text', () => {
    const keys = new Set(goldenKeys());
    for (const f of LEGACY_PROMPT_FIELDS) {
      if (f.kind !== 'text' || f.defaultText === '') continue;
      expect(keys.has(f.id), f.id).toBe(true);
      expect(goldenPrompt(f.id), f.id).toBe(f.defaultText);
    }
    expect(keys.has('agent.tools-guidance')).toBe(true);
  });

  it('finds the field for a prompt id', () => {
    expect(legacyFieldForPrompt('goal.judge.guidance')?.field).toBe('goalGuidance');
    expect(legacyFieldForPrompt('agent.tools-guidance')?.field).toBe('harnessToolsPrompt');
    expect(legacyFieldForPrompt('tool.patch_notify')?.field).toBe('toolPromptOverrides');
    expect(legacyFieldForPrompt('note.goal-set')).toBeUndefined();
  });
});

describe('the catalogue', () => {
  it('holds every entry, built once and valid', () => {
    expect(PROMPT_ENTRIES.length).toBeGreaterThan(0);
    expect(PROMPT_CATALOGUE.all).toEqual(PROMPT_ENTRIES);
  });

  it('has the groups of the Prompts page, in order', () => {
    expect(PROMPT_GROUPS).toEqual([
      'Goal judge',
      'Notes added to a chat',
      'Chat agent',
      'Voice',
      'Background jobs',
      'Meetings',
      'Patch tools',
    ]);
  });
});

describe('the context manifest and chat.context', () => {
  const manifest = {
    provider: 'claude',
    capturedAt: 1_700_000_000_000,
    items: [
      {
        id: 'patch.tools-guidance',
        kind: 'patch_prompt',
        owner: 'patch',
        grade: 'exact',
        label: 'Patch tools guidance',
        source: 'setting',
        promptId: 'agent.tools-guidance',
      },
      {
        id: 'claude-md',
        kind: 'file',
        owner: 'user',
        grade: 'listed',
        label: 'CLAUDE.md',
        source: '/work/CLAUDE.md',
        hash: 'f00',
        bytes: 120,
        tokens: 30,
      },
      {
        id: 'acp-tools',
        kind: 'not_sent',
        owner: 'patch',
        grade: 'exact',
        label: 'Patch tools guidance',
        source: 'setting',
        reason: 'ACP agents take no system prompt',
      },
    ],
  };
  const event = { type: 'chat.context', chatId: 'c1', seq: 4, hash: 'h', manifest };

  it('parses a manifest with the three kinds of item', () => {
    expect(ContextManifest.parse(manifest).items).toHaveLength(3);
  });

  it('carries a capture failure as an error, not as an empty success', () => {
    expect(
      ContextManifest.parse({ ...manifest, items: [], error: 'getContextUsage timed out' }).error,
    ).toBe('getContextUsage timed out');
    expect(ContextManifest.safeParse({ ...manifest, error: '' }).success).toBe(false);
  });

  it('lets a newer build add a kind, owner or grade without breaking this one', () => {
    const item = {
      ...manifest.items[0]!,
      kind: 'something_new',
      owner: 'someone',
      grade: 'guessed',
    };
    expect(ContextManifest.safeParse({ ...manifest, items: [item] }).success).toBe(true);
  });

  it('refuses an item with an extra key or no label', () => {
    expect(
      ContextManifest.safeParse({ ...manifest, items: [{ ...manifest.items[0]!, text: 'x' }] })
        .success,
    ).toBe(false);
    expect(
      ContextManifest.safeParse({ ...manifest, items: [{ ...manifest.items[0]!, label: '' }] })
        .success,
    ).toBe(false);
  });

  it('is a wire event, in the union and the lookup table', () => {
    expect(WireEvent.parse(event).type).toBe('chat.context');
    expect(ChatContextEvent.parse({ ...event, createdAt: 1, forSurfaceId: 's' }).seq).toBe(4);
    expect(EVENT_SCHEMAS['chat.context']).toBe(ChatContextEvent);
  });

  it('needs a chat, a seq and a hash', () => {
    for (const key of ['chatId', 'seq', 'hash', 'manifest'] as const) {
      const { [key]: _gone, ...rest } = event;
      expect(ChatContextEvent.safeParse(rest).success, key).toBe(false);
    }
  });
});
