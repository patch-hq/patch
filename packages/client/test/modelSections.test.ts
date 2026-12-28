import { describe, expect, it } from 'vitest';
import { modelSections, withSelected, type ChatRow } from '../src/index.js';

const m = (id: string, label: string) => ({ id, label });
const models = [
  m('claude-opus-5-5', 'Claude Opus 5.5'),
  m('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
  m('claude-haiku-4-5', 'Claude Haiku 4.5'),
  m('claude-opus-4-1', 'Claude Opus 4.1'),
  m('openai/gpt-5', 'GPT 5'),
];

let t = 0;
const chat = (model: string | null, over: Partial<ChatRow> = {}): ChatRow =>
  ({
    chatId: `c${++t}`,
    hostId: 'h',
    status: 'idle',
    jobId: null,
    model,
    lastUserActivity: t,
    ...over,
  }) as ChatRow;

const ids = (s: { models: { id: string }[] }) => s.models.map((x) => x.id);

describe('modelSections', () => {
  it('lists provider groups, newest model first, with no Recent when nothing was started', () => {
    const sections = modelSections(models, [], 'h', '');
    expect(sections.map((s) => s.key)).not.toContain('recent');
    expect(ids(sections[0]!)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-4-6',
      'claude-haiku-4-5',
      'claude-opus-4-1',
    ]);
  });

  it('puts the three most recent models the user started first, newest first, without topping up', () => {
    const chats = [
      chat('claude-opus-4-1'),
      chat('claude-sonnet-4-6'),
      chat('claude-sonnet-4-6'),
      chat('claude-haiku-4-5'),
      chat('claude-opus-5-5'),
    ];
    const [recent] = modelSections(models, chats, 'h', '');
    expect(recent?.key).toBe('recent');
    expect(ids(recent!)).toEqual(['claude-opus-5-5', 'claude-haiku-4-5', 'claude-sonnet-4-6']);
    expect(ids(modelSections(models, [chat('openai/gpt-5')], 'h', '')[0]!)).toEqual([
      'openai/gpt-5',
    ]);
  });

  it('counts only this host, live chats the user started, and models the catalogue lists', () => {
    const chats = [
      chat('claude-opus-5-5', { hostId: 'other' }),
      chat('claude-opus-4-1', { jobId: 'j' }),
      chat('claude-haiku-4-5', { status: 'deleted' }),
      chat('claude-sonnet-4-6', { chatId: 'thread_manager' }),
      chat('retired-model'),
      chat(null),
    ];
    expect(modelSections(models, chats, 'h', '').map((s) => s.key)).not.toContain('recent');
  });

  it('filters by label or id, ignoring case, and hides Recent while searching', () => {
    const chats = [chat('claude-opus-5-5')];
    const byLabel = modelSections(models, chats, 'h', ' OPUS ');
    expect(byLabel).toHaveLength(1);
    expect(ids(byLabel[0]!)).toEqual(['claude-opus-5-5', 'claude-opus-4-1']);
    expect(modelSections(models, chats, 'h', 'openai/gpt-5').map((s) => ids(s))).toEqual([
      ['openai/gpt-5'],
    ]);
    expect(modelSections(models, chats, 'h', 'nothing')).toEqual([]);
  });
});

describe('provider groups', () => {
  const sectionsOf = (list: { id: string; label: string }[]) => modelSections(list, [], 'h', '');
  it('groups by provider in first-seen order, newest first, unnumbered last', () => {
    const groups = sectionsOf([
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
    const [group] = sectionsOf([
      m('claude-b', 'Beta'),
      m('claude-s', 'Sonnet 5'),
      m('claude-a', 'Alpha'),
      m('claude-o', 'Opus 5'),
    ]);
    expect(group?.models.map((x) => x.label)).toEqual(['Sonnet 5', 'Opus 5', 'Beta', 'Alpha']);
  });

  it('reads a missing version part as zero', () => {
    const [group] = sectionsOf([
      m('claude-1', 'Opus 5'),
      m('claude-2', 'Opus 5.1'),
      m('claude-3', 'Opus 5'),
    ]);
    expect(group?.models.map((x) => x.id)).toEqual(['claude-2', 'claude-1', 'claude-3']);
  });

  it('names the codex provider ChatGPT', () => {
    expect(sectionsOf([m('openai/gpt-5', 'GPT 5')])[0]?.label).toBe('ChatGPT');
  });
});

describe('withSelected', () => {
  const list = [{ id: 'a', label: 'A' }];
  it('adds a selected model the list lacks, and nothing else', () => {
    expect(withSelected(list, 'gone')).toEqual([...list, { id: 'gone', label: 'gone' }]);
    expect(withSelected(list, 'a')).toBe(list);
    expect(withSelected(list, null)).toBe(list);
    expect(withSelected(list, '')).toBe(list);
  });
});
