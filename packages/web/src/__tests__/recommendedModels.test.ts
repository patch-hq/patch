import { describe, expect, it } from 'vitest';
import { recommendedModels } from '../routes/WelcomeRoute.js';

const m = (id: string) => ({ id, label: id });

describe('recommendedModels', () => {
  it('shows the newest of each family first, Sonnet as the default, the rest behind More', () => {
    const { recommended, rest, def } = recommendedModels([
      m('claude-opus-5'),
      m('claude-sonnet-5'),
      m('claude-haiku-5'),
      m('claude-opus-4-1'),
      m('claude-sonnet-4-5'),
    ]);
    expect(recommended.map((x) => x.id)).toEqual([
      'claude-sonnet-5',
      'claude-opus-5',
      'claude-haiku-5',
    ]);
    expect(rest.map((x) => x.id)).toEqual(['claude-opus-4-1', 'claude-sonnet-4-5']);
    expect(def?.id).toBe('claude-sonnet-5');
  });

  it('lists Fable beside the other Claude families', () => {
    const { recommended } = recommendedModels([m('claude-fable-5-2'), m('claude-sonnet-5-5')]);
    expect(recommended.map((x) => x.id)).toEqual(['claude-sonnet-5-5', 'claude-fable-5-2']);
  });

  it('shows the first four of another provider, starting on the top one', () => {
    const ids = ['gpt-6-astra', 'gpt-5-6-terra', 'gpt-5-codex', 'gpt-5', 'gpt-4-1'];
    const { recommended, rest, def } = recommendedModels(ids.map(m));
    expect(recommended.map((x) => x.id)).toEqual(ids.slice(0, 4));
    expect(rest.map((x) => x.id)).toEqual(['gpt-4-1']);
    expect(def?.id).toBe('gpt-6-astra');
  });
});
