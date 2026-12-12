import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/api/rest', () => ({ api: {} }));

const { aboutEntries, aboutItems } = await import('../src/components/chat/status/aboutBuilders');
import type { AboutContext } from '../src/components/chat/status/aboutBuilders';
import { goalSetFixture } from './testUtils/goalSet';
import type { ChatRow } from '../src/stores/types';

function ctx(row: Partial<ChatRow>, over: Partial<AboutContext> = {}): AboutContext {
  return {
    row: { chatId: 'c1', todos: [], status: 'active', ...row } as ChatRow,
    queuedTasks: undefined,
    tasksSummoned: false,
    parentName: undefined,
    jobName: null,
    providerContext: undefined,
    contextVerbosity: 'off',
    navigate: () => {},
    ...over,
  };
}

const entries = (c: AboutContext) => aboutEntries(c, [], [], 0);
const ids = (c: AboutContext): string[] => aboutItems(entries(c), c).map((i) => i.id);

describe('about builders', () => {
  it('builds nothing for an ordinary chat', () => {
    expect(ids(ctx({}))).toEqual([]);
  });

  it('shows the goal, its phase and position', () => {
    const c = ctx({ goalSet: goalSetFixture() });
    const [goal] = aboutItems(entries(c), c);
    expect(goal?.id).toBe('goal');
    expect(goal?.summary).toBe('Ship it');
    expect(goal?.warn).toBe(false);
    const s = ctx({ goalSet: goalSetFixture({ phase: 'needs_you' }) });
    const [stuck] = aboutItems(entries(s), s);
    expect(stuck?.warn).toBe(true);
  });

  it('ignores a blank reminder', () => {
    expect(ids(ctx({ reminder: '  ' }))).toEqual([]);
    expect(ids(ctx({ reminder: 'Stand up' }))).toEqual(['reminder']);
  });

  it('shows an empty task list only when summoned or a draft is held', () => {
    expect(ids(ctx({}))).toEqual([]);
    expect(ids(ctx({}, { tasksSummoned: true }))).toEqual(['tasks']);
    const c = ctx({}, { queuedTasks: 2 });
    expect(aboutItems(entries(c), c)[0]?.summary).toBe('Add tasks · 2 queued');
  });

  it('names the parent chat and navigates to it', () => {
    const navigate = vi.fn();
    const c = ctx({ parentChatId: 'p1' }, { parentName: 'Plan', navigate });
    const [parent] = aboutItems(entries(c), c);
    expect(parent?.summary).toBe('Started by "Plan" chat');
    parent?.onPress?.();
    expect(navigate).toHaveBeenCalledWith('/chats/p1');
  });

  it('hides provider context when verbosity is off', () => {
    const held = { claude: { label: 'Claude', text: 'x', count: 1, firstSeq: 1 } };
    expect(ids(ctx({}, { providerContext: held, contextVerbosity: 'off' }))).toEqual([]);
    expect(ids(ctx({}, { providerContext: held, contextVerbosity: 'full' }))).toEqual(['context']);
  });

  it('draws archived state', () => {
    expect(ids(ctx({ status: 'archived' }))).toEqual(['archived']);
  });

  it('counts each kind of live thing on a chip of its own, in kind order, never merged', () => {
    const live = (kind: 'agent' | 'watch' | 'process' | 'tick', id: string) => ({
      id,
      kind,
      label: id,
    });
    const running = [
      live('process', 'p1'),
      live('watch', 'w1'),
      live('agent', 'a1'),
      live('process', 'p2'),
      live('agent', 'a2'),
      live('agent', 'a3'),
      live('tick', 't1'),
    ];
    const got = aboutEntries(ctx({}), [], running, 0);
    expect(got.map((e) => [e.id, e.kind, e.text])).toEqual([
      ['agent', 'agent', '3 agents'],
      ['watch', 'watch', '1 watch'],
      ['process', 'process', '2 processes'],
      ['tick', 'tick', '1 job tick'],
    ]);
  });

  it('leaves ended things out of the chips', () => {
    const got = aboutEntries(ctx({}), [], [{ id: 'a', kind: 'agent', label: 'a', endedAt: 4 }], 0);
    expect(got).toEqual([]);
  });
});
