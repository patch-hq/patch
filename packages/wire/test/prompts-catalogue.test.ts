// The catalogue as a whole: every entry is well formed, each provider mark follows the provider
// table (so a new provider cannot silently get or miss a prompt), every legacy setting has its
// entry, and every entry whose text is a whole golden prompt matches that golden byte for byte.

import { describe, expect, it } from 'vitest';
import {
  GENERATED_TOOL_PROMPTS,
  LEGACY_PROMPT_FIELDS,
  PROMPT_CATALOGUE,
  PROMPT_GROUPS,
  PROVIDERS,
  patchToolPromptId,
} from '../src/index.js';
import { goldenKeys, goldenPrompt } from './golden/index.js';

const entries = PROMPT_CATALOGUE.all;

describe('every entry', () => {
  it('is in a known group and says who reads it', () => {
    for (const e of entries) {
      expect(PROMPT_GROUPS, e.id).toContain(e.group);
      expect(e.title.trim(), e.id).not.toBe('');
      expect(e.readBy.trim(), e.id).not.toBe('');
    }
  });

  it('names real providers, never an unknown one', () => {
    const known = new Set<string>(PROVIDERS.map((p) => p.id));
    for (const e of entries) {
      expect(e.sentTo.providers.length, e.id).toBeGreaterThan(0);
      for (const p of e.sentTo.providers) expect(known.has(p), `${e.id}: ${p}`).toBe(true);
    }
  });
});

describe('provider marks follow the provider table', () => {
  const withSystemPrompt = PROVIDERS.filter((p) => p.capabilities.systemPrompt).map((p) => p.id);
  const sentTo = (id: string): readonly string[] => PROMPT_CATALOGUE.get(id).sentTo.providers;

  it('text appended to a system prompt goes only to providers that take one', () => {
    for (const id of [
      'agent.tools-guidance',
      'agent.system-prompt',
      'agent.manager-prompt',
      'agent.subagent-reply',
    ]) {
      expect(sentTo(id), id).toEqual(withSystemPrompt);
    }
    expect(sentTo('agent.tools-guidance')).not.toContain('acp');
  });

  it('the judge and the one-shot jobs are not sent to ACP agents, which have no one-shot route', () => {
    for (const e of entries.filter(
      (x) => x.id.startsWith('goal.judge.') || x.id.startsWith('oneshot.'),
    )) {
      expect(e.sentTo.providers, e.id).not.toContain('acp');
    }
  });
});

describe('notes', () => {
  it('each note entry has the label it appears under in a chat', () => {
    const notes = entries.filter(
      (e) => e.group === 'Notes added to a chat' && !e.id.startsWith('note.mcp-restored'),
    );
    expect(notes.length).toBeGreaterThan(15);
    for (const e of notes) expect(e.noteLabel?.text.trim(), e.id).toBeTruthy();
  });
});

describe('the settings that held a prompt before the catalogue', () => {
  it('each has an entry, or entries for each key', () => {
    for (const f of LEGACY_PROMPT_FIELDS) {
      if (f.kind === 'record') {
        expect(
          entries.some((e) => e.id.startsWith(f.idPrefix)),
          f.field,
        ).toBe(true);
      } else {
        expect(PROMPT_CATALOGUE.has(f.id), f.id).toBe(true);
        if (f.kind === 'text') expect(PROMPT_CATALOGUE.get(f.id).default, f.id).toBe(f.defaultText);
      }
    }
  });
});

describe('golden prompts', () => {
  it('an entry with no slots whose id is a golden key is that golden (a note is checked in the host: its golden has the frame; a tool below)', () => {
    const keys = new Set(goldenKeys());
    // The speaker rules are the first part of a golden that goes on with the person's own prompt.
    const assembled = new Set([
      'voice.speaker.owner',
      'voice.speaker.household',
      'voice.speaker.guest',
    ]);
    const checked = entries.filter(
      (e) =>
        e.slots.length === 0 &&
        keys.has(e.id) &&
        e.group !== 'Notes added to a chat' &&
        !e.id.startsWith('tool.') &&
        !assembled.has(e.id),
    );
    expect(checked.length).toBeGreaterThan(30);
    for (const e of checked) expect(e.default, e.id).toBe(goldenPrompt(e.id));
  });

  it('each Patch tool is its golden: the description, then one line per parameter', () => {
    for (const tool of GENERATED_TOOL_PROMPTS.patch) {
      const description = PROMPT_CATALOGUE.get(patchToolPromptId(tool.name)).default;
      const params = tool.params.map(
        (p) =>
          `\n[param] ${p.path}: ${PROMPT_CATALOGUE.get(patchToolPromptId(tool.name, p.path)).default}`,
      );
      const golden = goldenPrompt(`tool.${tool.name}`);
      // A path a wrapped type describes twice appears twice in the golden; the catalogue keeps the outermost.
      const seen = new Set<string>();
      const lines = golden.split('\n[param] ');
      const head = lines.shift()!;
      const deduped = lines.filter((l) => {
        const path = l.split(': ')[0]!;
        return !seen.has(path) && seen.add(path);
      });
      expect(description + params.join(''), tool.name).toBe(
        [head, ...deduped.map((l) => `\n[param] ${l}`)].join(''),
      );
    }
  });
});
