// The server's half of the prompt catalogue: validation and merge.

import { describe, it, expect } from 'vitest';
import {
  createCatalogue,
  type PromptEntry,
  type PromptOverride,
  type PromptOverrides,
} from '@patch/wire';
import { mergePromptOverrides, promptOverrideProblems } from '../src/prompt-overrides.js';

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
      ),
    ).toEqual([]);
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
