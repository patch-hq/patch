import { describe, expect, it } from 'vitest';
import { modelSections, type ChatRow } from '../src/index.js';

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
