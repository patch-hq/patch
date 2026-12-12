// The catalogue's entries against the golden prompts: the text moved into wire, byte for byte.
// Entries that are a whole prompt on their own are checked here; assembled prompts (a judge prompt
// is a dozen entries joined) are checked through the host's builders in
// `packages/host/test/prompt-goldens.test.ts`.

import { describe, expect, it } from 'vitest';
import { PROMPT_CATALOGUE, renderPrompt } from '../src/index.js';
import { goldenPrompt } from './golden/index.js';

/** [entry id, slot values, golden key]. */
const WHOLE: ReadonlyArray<readonly [string, Record<string, string>, string]> = [
  ['goal.judge.appeal', {}, 'goal.judge.appeal'],
  ['goal.verdict.ack', {}, 'goal.judge.verdict-ack'],
  ['goal.judge.core', { tools: '' }, 'goal.judge.core.trust'],
  [
    'goal.judge.core',
    { tools: PROMPT_CATALOGUE.get('goal.judge.core-tools').default },
    'goal.judge.core.review',
  ],
  [
    'goal.draft',
    { transcript: 'User: please get the supplier quote\nAgent: looking now' },
    'goal.draft',
  ],
];

describe('catalogue entries match the golden prompts', () => {
  it.each(WHOLE)('%s', (id, values, key) => {
    expect(renderPrompt(PROMPT_CATALOGUE.get(id), values)).toBe(goldenPrompt(key));
  });
});

describe('the catalogue', () => {
  it('has unique ids and a default each entry accepts', () => {
    // createCatalogue throws on a duplicate or an invalid default, so building it is the check.
    expect(PROMPT_CATALOGUE.all.length).toBeGreaterThan(0);
    expect(new Set(PROMPT_CATALOGUE.all.map((e) => e.id)).size).toBe(PROMPT_CATALOGUE.all.length);
  });
});
