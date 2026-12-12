// The server's half of the prompt catalogue: validation, merge, the one-off migration of every
// legacy prompt field, and the derive / write-through round trip.

import { describe, it, expect } from 'vitest';
import {
  createCatalogue,
  DEFAULT_SHARED_SETTINGS,
  LEGACY_PROMPT_FIELDS,
  type PromptEntry,
  type PromptOverride,
  type PromptOverrides,
} from '@patch/wire';
import {
  deriveLegacyFields,
  hashPromptText,
  mergePromptOverrides,
  migrateLegacyFields,
  promptOverrideProblems,
  writeThroughLegacy,
} from '../src/prompt-overrides.js';

const entry = (over: Partial<PromptEntry> & { id: string }): PromptEntry => ({
  group: 'Chat agent',
  title: over.id,
  readBy: 'a test',
  default: 'default text',
  slots: [],
  sentTo: { providers: ['claude'] },
  owner: 'patch',
  ...over,
});

const catalogue = createCatalogue([
  entry({
    id: 'goal.judge.core',
    default: 'Rule on {goals}.',
    slots: [{ name: 'goals', meaning: 'the goals', required: true }],
  }),
  entry({ id: 'agent.tools-guidance', default: 'tools', allowEmpty: true }),
  entry({ id: 'tool.patch_notify', default: 'Notify the user' }),
]);
const none = createCatalogue([]);

const edit = (text: string, editedAt = 1): PromptOverride => ({ text, baseHash: 'h', editedAt });

describe('promptOverrideProblems', () => {
  it('names the prompt and the reason for each refusal', () => {
    const problems = promptOverrideProblems(
      {
        'goal.judge.core': edit('no slot here {typo}'),
        'agent.tools-guidance': edit(''),
        'tool.patch_notify': edit(' '),
        'no.such': edit('x'),
      },
      catalogue,
      new Set(['goal.judge.core', 'agent.tools-guidance', 'tool.patch_notify', 'no.such']),
    );
    expect(problems).toEqual([
      'goal.judge.core: it must keep {goals}',
      'goal.judge.core: {typo} is not a slot of this prompt',
      'tool.patch_notify: the text cannot be empty',
      'no.such: there is no prompt with that id',
    ]);
  });

  it('lets an allowEmpty prompt be empty, JSON braces stand, and a delete of an unknown id through', () => {
    expect(
      promptOverrideProblems(
        {
          'agent.tools-guidance': edit(''),
          'tool.patch_notify': edit('{"a": {"b": 1}}'),
          gone: null,
        },
        catalogue,
        new Set(['agent.tools-guidance', 'tool.patch_notify', 'gone']),
      ),
    ).toEqual([]);
  });

  it('checks a legacy write only against an entry the catalogue has', () => {
    expect(promptOverrideProblems({ 'voice.guest': edit('{whatever}') }, none, new Set())).toEqual(
      [],
    );
  });
});

describe('mergePromptOverrides', () => {
  const held: PromptOverrides = { 'goal.judge.core': edit('Rule on {goals}!'), other: edit('o') };

  it('merges by id, null deletes, other ids are untouched', () => {
    const merged = mergePromptOverrides(
      held,
      { 'tool.patch_notify': edit('mine'), other: null },
      catalogue,
    );
    expect(Object.keys(merged).sort()).toEqual(['goal.judge.core', 'tool.patch_notify']);
    expect(held).toHaveProperty('other');
  });

  it('text equal to the default deletes the override', () => {
    expect(
      mergePromptOverrides(held, { 'goal.judge.core': edit('Rule on {goals}.') }, catalogue),
    ).toEqual({ other: edit('o') });
  });
});

describe('legacy prompt fields', () => {
  const text = LEGACY_PROMPT_FIELDS.filter((f) => f.kind === 'text');

  it('every legacy default is what a fresh install holds, so an untouched settings file migrates to nothing', () => {
    for (const f of text) {
      expect(DEFAULT_SHARED_SETTINGS[f.field], f.field).toBe(f.kind === 'text' && f.defaultText);
    }
    expect(DEFAULT_SHARED_SETTINGS.harnessToolsPrompt).toBeNull();
    expect(DEFAULT_SHARED_SETTINGS.toolPromptOverrides).toEqual({});
    expect(migrateLegacyFields(DEFAULT_SHARED_SETTINGS, {}, 5, none)).toEqual({});
  });

  it.each(text.map((f) => [f.field, f] as const))('migrates %s', (_name, f) => {
    if (f.kind !== 'text') throw new Error('unreachable');
    const migrated = migrateLegacyFields(
      { ...DEFAULT_SHARED_SETTINGS, [f.field]: 'my edit' },
      {},
      7,
      none,
    );
    expect(migrated).toEqual({
      [f.id]: { text: 'my edit', baseHash: hashPromptText(f.defaultText), editedAt: 7 },
    });
    // And the field is derived back from it.
    expect(deriveLegacyFields(migrated)[f.field]).toBe('my edit');
  });

  it('migrates harnessToolsPrompt: null is no override, empty is an override that turns it off', () => {
    const off = migrateLegacyFields({ harnessToolsPrompt: '' }, {}, 1, none);
    expect(off['agent.tools-guidance']?.text).toBe('');
    expect(deriveLegacyFields(off).harnessToolsPrompt).toBe('');
    expect(migrateLegacyFields({ harnessToolsPrompt: null }, {}, 1, none)).toEqual({});
    expect(deriveLegacyFields({}).harnessToolsPrompt).toBeNull();
  });

  it('migrates toolPromptOverrides to one override per tool, and derives only descriptions back', () => {
    const migrated = migrateLegacyFields(
      { toolPromptOverrides: { patch_notify: 'N', patch_spawn: 'S' } },
      {},
      1,
      catalogue,
    );
    expect(Object.keys(migrated).sort()).toEqual(['tool.patch_notify', 'tool.patch_spawn']);
    expect(migrated['tool.patch_notify']?.baseHash).toBe(hashPromptText('Notify the user'));
    const withParam = { ...migrated, 'tool.patch_notify.message': edit('param text') };
    expect(deriveLegacyFields(withParam).toolPromptOverrides).toEqual({
      patch_notify: 'N',
      patch_spawn: 'S',
    });
  });

  it('an override already present beats the legacy value', () => {
    const migrated = migrateLegacyFields(
      { managerPrompt: 'old' },
      { 'agent.manager-prompt': edit('newer') },
      9,
      none,
    );
    expect(migrated['agent.manager-prompt']?.text).toBe('newer');
  });

  it('derives every default with no overrides', () => {
    const derived = deriveLegacyFields({});
    for (const f of LEGACY_PROMPT_FIELDS) {
      expect(derived[f.field]).toEqual(DEFAULT_SHARED_SETTINGS[f.field]);
    }
  });

  describe('write-through', () => {
    it.each(text.map((f) => [f.field, f] as const))(
      '%s round trips: write, derive, write the default back',
      (_name, f) => {
        if (f.kind !== 'text') throw new Error('unreachable');
        const patch = writeThroughLegacy({ [f.field]: 'edited' }, {}, 3, none);
        expect(patch[f.id]).toEqual({
          text: 'edited',
          baseHash: hashPromptText(f.defaultText),
          editedAt: 3,
        });
        const overrides = mergePromptOverrides({}, patch, none);
        expect(deriveLegacyFields(overrides)[f.field]).toBe('edited');
        const back = writeThroughLegacy({ [f.field]: f.defaultText }, overrides, 4, none);
        expect(back).toEqual({ [f.id]: null });
      },
    );

    it('a field that already holds the value written changes nothing', () => {
      const held = { 'agent.manager-prompt': edit('mine', 1) };
      expect(writeThroughLegacy({ managerPrompt: 'mine' }, held, 99, none)).toEqual({});
      expect(writeThroughLegacy({ ...DEFAULT_SHARED_SETTINGS }, {}, 99, none)).toEqual({});
    });

    it('harnessToolsPrompt: text sets, empty sets an empty override, null deletes', () => {
      const set = writeThroughLegacy({ harnessToolsPrompt: '' }, {}, 1, none);
      expect(set['agent.tools-guidance']?.text).toBe('');
      expect(
        writeThroughLegacy(
          { harnessToolsPrompt: null },
          { 'agent.tools-guidance': edit('') },
          1,
          none,
        ),
      ).toEqual({ 'agent.tools-guidance': null });
    });

    it('toolPromptOverrides replaces the old record whole: a tool left out is reset', () => {
      const held: PromptOverrides = {
        'tool.patch_notify': edit('N'),
        'tool.patch_spawn': edit('S'),
        'tool.patch_spawn.folder': edit('param'),
      };
      const patch = writeThroughLegacy(
        { toolPromptOverrides: { patch_notify: 'N', patch_peek: 'P' } },
        held,
        2,
        none,
      );
      expect(patch).toEqual({
        'tool.patch_peek': { text: 'P', baseHash: hashPromptText(''), editedAt: 2 },
        'tool.patch_spawn': null,
      });
    });
  });
});
