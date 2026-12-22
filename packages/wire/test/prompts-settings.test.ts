import { describe, expect, it } from 'vitest';
import {
  ChatContextEvent,
  ContextManifest,
  DEFAULT_SHARED_SETTINGS,
  EVENT_SCHEMAS,
  PROMPT_CATALOGUE,
  PROMPT_ENTRIES,
  PROMPT_GROUPS,
  PromptOverride,
  SharedSettings,
  SharedSettingsPatch,
  WireEvent,
} from '../src/index.js';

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
    expect(SharedSettingsPatch.parse({ goalModel: 'x' })).toEqual({ goalModel: 'x' });
    expect(SharedSettingsPatch.safeParse({ nonsense: 1 }).success).toBe(false);
  });

  it('refuses a setting nothing reads', () => {
    expect(SharedSettingsPatch.safeParse({ managerPrompt: 'x' }).success).toBe(false);
    expect(SharedSettingsPatch.safeParse({ sweepEnabled: true }).success).toBe(false);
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
