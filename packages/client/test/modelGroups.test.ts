import { describe, expect, it } from 'vitest';
import { groupModelsByProvider } from '../src/index.js';

const m = (id: string, label: string) => ({ id, label }) as never;

describe('groupModelsByProvider', () => {
  it('groups by provider in first-seen order, newest first, unnumbered last', () => {
    const groups = groupModelsByProvider([
      m('claude-opus-4-1', 'Opus 4.1'),
      m('openai/gpt-5', 'GPT 5'),
      m('claude-custom', 'Custom'),
      m('claude-opus-5-5', 'Opus 5.5'),
      m('claude-opus-5', 'Opus 5'),
    ]);
    expect(groups.map((g) => g.models.map((x) => x.label))).toEqual([
      ['Opus 5.5', 'Opus 5', 'Opus 4.1', 'Custom'],
      ['GPT 5'],
    ]);
  });

  it("keeps the host's order between equal versions and between unnumbered labels", () => {
    const [group] = groupModelsByProvider([
      m('claude-b', 'Beta'),
      m('claude-s', 'Sonnet 5'),
      m('claude-a', 'Alpha'),
      m('claude-o', 'Opus 5'),
    ]);
    expect(group?.models.map((x) => x.label)).toEqual(['Sonnet 5', 'Opus 5', 'Beta', 'Alpha']);
  });

  it('reads a missing version part as zero', () => {
    const [group] = groupModelsByProvider([
      m('claude-1', 'Opus 5'),
      m('claude-2', 'Opus 5.1'),
      m('claude-3', 'Opus 5'),
    ]);
    expect(group?.models.map((x) => x.id)).toEqual(['claude-2', 'claude-1', 'claude-3']);
  });

  it('names the codex provider ChatGPT', () => {
    expect(groupModelsByProvider([m('openai/gpt-5', 'GPT 5')])[0]?.label).toBe('ChatGPT');
  });
});
