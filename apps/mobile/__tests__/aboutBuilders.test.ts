import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/api/rest', () => ({ api: {} }));

const { buildAboutItems, ABOUT_BUILDERS } =
  await import('../src/components/chat/status/aboutBuilders');
import type { AboutContext } from '../src/components/chat/status/aboutBuilders';
import { goalSetFixture } from './testUtils/goalSet';
import type { ChatRow } from '../src/stores/types';

function ctx(row: Partial<ChatRow>, over: Partial<AboutContext> = {}): AboutContext {
  return {
    row: { chatId: 'c1', todos: [], status: 'active', ...row } as ChatRow,
    queuedTasks: 0,
    hasTaskDraft: false,
    tasksSummoned: false,
    artifacts: [],
    openArtifact: () => {},
    parentName: null,
    jobLabel: 'Loading job…',
    providerContext: undefined,
    contextVerbosity: 'off',
    navigate: () => {},
    ...over,
  };
}

const ids = (c: AboutContext): string[] =>
  buildAboutItems(c)
    .filter((i) => i !== null)
    .map((i) => i.id);

describe('about builders', () => {
  it('builds nothing for an ordinary chat', () => {
    expect(ids(ctx({}))).toEqual([]);
  });

  it('yields one item per descriptor, null when it does not apply', () => {
    expect(buildAboutItems(ctx({}))).toHaveLength(ABOUT_BUILDERS.length);
  });

  it('shows the goal, its phase and position', () => {
    const [goal] = buildAboutItems(ctx({ goalSet: goalSetFixture() }));
    expect(goal?.id).toBe('goal');
    expect(goal?.summary).toBe('Ship it');
    expect(goal?.warn).toBeUndefined();
    const [stuck] = buildAboutItems(ctx({ goalSet: goalSetFixture({ phase: 'needs_you' }) }));
    expect(stuck?.warn).toBe(true);
  });

  it('ignores a blank reminder', () => {
    expect(ids(ctx({ reminder: '  ' }))).toEqual([]);
    expect(ids(ctx({ reminder: 'Stand up' }))).toEqual(['reminder']);
  });

  it('shows an empty task list only when summoned or a draft is held', () => {
    expect(ids(ctx({}))).toEqual([]);
    expect(ids(ctx({}, { tasksSummoned: true }))).toEqual(['tasks']);
    expect(ids(ctx({}, { hasTaskDraft: true, queuedTasks: 2 }))).toEqual(['tasks']);
    const [, tasks] = buildAboutItems(ctx({}, { hasTaskDraft: true, queuedTasks: 2 }));
    expect(tasks?.summary).toBe('Add tasks · 2 queued');
  });

  it('opens a lone artifact directly and lists several', () => {
    const a = { id: 'a', title: 'One', url: '/a' } as never;
    const b = { id: 'b', title: 'Two', url: '/b' } as never;
    const open = vi.fn();
    const lone = buildAboutItems(ctx({}, { artifacts: [a], openArtifact: open })).find(
      (i) => i?.id === 'artifacts',
    );
    lone?.onPress?.();
    expect(open).toHaveBeenCalledWith(a);
    expect(lone?.detail).toBeUndefined();
    const many = buildAboutItems(ctx({}, { artifacts: [a, b] })).find((i) => i?.id === 'artifacts');
    expect(many?.summary).toBe('One +1 more');
    expect(many?.detail).toBeDefined();
  });

  it('names the parent chat and navigates to it', () => {
    const navigate = vi.fn();
    const parent = buildAboutItems(
      ctx({ parentChatId: 'p1' }, { parentName: 'Plan', navigate }),
    ).find((i) => i?.id === 'parent');
    expect(parent?.summary).toBe('Started by "Plan" chat');
    parent?.onPress?.();
    expect(navigate).toHaveBeenCalledWith('/chats/p1');
  });

  it('hides provider context when verbosity is off', () => {
    const held = { claude: { label: 'Claude', text: 'x', count: 1, firstSeq: 1 } };
    expect(ids(ctx({}, { providerContext: held, contextVerbosity: 'off' }))).toEqual([]);
    expect(ids(ctx({}, { providerContext: held, contextVerbosity: 'full' }))).toEqual(['context']);
  });

  it('draws archived and hidden states', () => {
    expect(ids(ctx({ status: 'archived' }))).toEqual(['archived']);
  });
});
