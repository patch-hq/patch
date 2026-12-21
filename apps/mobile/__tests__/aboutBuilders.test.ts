import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/api/rest', () => ({ api: {} }));

const { aboutEntries, aboutItems } = await import('../src/components/chat/status/aboutBuilders');
import type { AboutContext } from '../src/components/chat/status/aboutBuilders';
import { goalSetFixture } from './testUtils/goalSet';
import { type ChatRow } from '@patch/client';
import { describeChatStatus } from '@patch/wire';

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

const entries = (c: AboutContext) =>
  aboutEntries(
    c,
    describeChatStatus(
      {
        ...c.row,
        goalSet: c.row.goalSet ?? null,
        reminder: c.row.reminder ?? null,
        jobId: c.row.jobId ?? null,
        parentName: c.parentName,
        running: [],
        artifacts: [],
      },
      0,
    ),
  );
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
});
