import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatRunningEvent, RunningItem, WireEvent } from '@patch/wire';
import { MAX_ENDED_ITEMS, RunningWork } from '../src/chat/running.js';

// spec/02 § Running work — the owners are faked: this is about when the list is
// published, what is in it, and where a stop goes.

const agent = (id: string, over: Partial<RunningItem> = {}): RunningItem =>
  ({
    kind: 'agent',
    id,
    label: id,
    status: 'running',
    startedAt: 10,
    canStop: true,
    ...over,
  }) as RunningItem;
const watch = (id: string, over: Partial<RunningItem> = {}): RunningItem =>
  ({
    kind: 'watch',
    id,
    label: id,
    status: 'running',
    startedAt: 20,
    canStop: true,
    command: 'x',
    outputFile: '/o',
    ...over,
  }) as RunningItem;
const proc = (id: string, over: Partial<RunningItem> = {}): RunningItem =>
  ({
    kind: 'process',
    id,
    label: id,
    status: 'running',
    startedAt: 30,
    canStop: true,
    pid: 1,
    command: 'x',
    ...over,
  }) as RunningItem;
const ended = (i: RunningItem, endedAt: number): RunningItem =>
  ({ ...i, status: 'done', canStop: false, endedAt }) as RunningItem;

function setup(quietMs = 20) {
  const sources = {
    agents: [] as RunningItem[],
    watches: [] as RunningItem[],
    strays: [] as RunningItem[],
  };
  let problem: string | undefined;
  let parents: string[] = [];
  let watchChats: string[] = [];
  const scans: string[] = [];
  const sent: WireEvent[] = [];
  const stops: string[] = [];
  const states: string[] = [];
  const live = (xs: RunningItem[]) => xs.filter((i) => i.endedAt === undefined).length;
  const host = {
    chatState: {
      loaded: (id: string) => (id === 'c1' || id === 'c2' ? {} : undefined),
      has: (id: string) => id === 'c1',
    },
    startup: { ensureLoaded: (id: string) => (id === 'c1' || id === 'c2' ? {} : undefined) },
    delegates: {
      liveParents: () => parents,
      runningItems: () => sources.agents,
      liveCount: () => live(sources.agents),
      stop: async (_p: string, id: string) => stops.push(`agent:${id}`) > 0,
    },
    watches: {
      liveChatIds: () => watchChats,
      runningItems: () => sources.watches,
      liveCount: () => live(sources.watches),
      stop: (_c: string, id: string) => stops.push(`watch:${id}`) > 0,
    },
    strays: {
      scan: async () => void scans.push('scan'),
      items: () => sources.strays,
      liveCount: () => live(sources.strays),
      problems: () => problem,
      stop: async (_c: string, id: string) => stops.push(`process:${id}`) > 0,
    },
    events: { emit: (e: WireEvent) => void sent.push(e) },
    emitState: (id: string) => void states.push(id),
    opts: { runningQuietMs: quietMs },
  };
  const running = new RunningWork(host as never);
  const lists = () => sent.filter((e): e is ChatRunningEvent => e.type === 'chat.running');
  return {
    running,
    sources,
    sent,
    stops,
    states,
    lists,
    setProblem: (p?: string) => (problem = p),
    setLive: (p: string[], w: string[]) => {
      parents = p;
      watchChats = w;
    },
    scans,
  };
}

afterEach(() => vi.useRealTimers());

describe('RunningWork', () => {
  it('publishes the whole list when it changes, and nothing when it has not', () => {
    const t = setup();
    t.running.changed('c1');
    expect(t.lists()).toEqual([]);
    t.sources.agents = [agent('a')];
    t.running.changed('c1');
    t.running.changed('c1');
    expect(t.lists()).toHaveLength(1);
    t.sources.watches = [watch('w')];
    t.running.changed('c1');
    expect(
      t
        .lists()
        .at(-1)
        ?.items.map((i) => i.id),
    ).toEqual(['w', 'a']);
  });

  it('tells the sidebar when the number running moves, and only then', () => {
    const t = setup();
    t.sources.agents = [agent('a')];
    t.running.changed('c1');
    expect(t.states).toEqual(['c1']);
    t.sources.agents = [agent('a', { lastActivityAt: 99 })];
    t.running.changed('c1');
    expect(t.states).toEqual(['c1']);
    t.sources.agents = [ended(agent('a'), 50)];
    t.running.changed('c1');
    expect(t.states).toEqual(['c1', 'c1']);
    expect(t.running.counts('c1')).toEqual({ running: 0, agents: 0 });
  });

  it('counts agents, watches and processes from the sources', () => {
    const t = setup();
    t.sources.agents = [agent('a'), ended(agent('b'), 5)];
    t.sources.watches = [watch('w')];
    t.sources.strays = [proc('p')];
    expect(t.running.counts('c1')).toEqual({ running: 3, agents: 1 });
  });

  it('puts live items newest first, then keeps only the most recent ended', () => {
    const t = setup();
    t.sources.agents = Array.from({ length: MAX_ENDED_ITEMS + 3 }, (_, i) =>
      ended(agent(`e${i}`), i),
    );
    t.sources.watches = [watch('w', { startedAt: 5 }), watch('w2', { startedAt: 9 })];
    const items = t.running.items('c1');
    expect(items.map((i) => i.id).slice(0, 2)).toEqual(['w2', 'w']);
    expect(items).toHaveLength(2 + MAX_ENDED_ITEMS);
    expect(items[2]?.id).toBe(`e${MAX_ENDED_ITEMS + 2}`);
  });

  it('empties the list once with nothing left, and says so again only if something returns', () => {
    const t = setup();
    t.sources.agents = [agent('a')];
    t.running.changed('c1');
    t.sources.agents = [];
    t.running.changed('c1');
    t.running.changed('c1');
    expect(t.lists().map((l) => l.items.length)).toEqual([1, 0]);
    expect(t.running.snapshot()).toEqual([]);
  });

  it('carries a failed stray scan as a problem, and snapshots non-empty lists for a reconnect', () => {
    const t = setup();
    t.setProblem('no btime');
    t.running.changed('c1');
    expect(t.lists().at(-1)).toMatchObject({
      items: [],
      problems: [{ kind: 'process', message: 'no btime' }],
    });
    expect(t.running.snapshot()).toHaveLength(1);
  });

  it('at start publishes the list of every chat with live work, so a reconnect has it to resend', () => {
    const t = setup();
    t.sources.agents = [agent('a')];
    t.setLive(['c1'], ['c1', 'c2']);
    t.running.start();
    expect(t.lists().map((l) => l.chatId)).toEqual(['c1', 'c2']);
    expect(t.running.snapshot().map((l) => l.chatId)).toEqual(['c1', 'c2']);
    expect(t.scans).toEqual(['scan']);
  });

  it('at start publishes nothing for a chat with no live work or one that is gone', () => {
    const t = setup();
    t.setLive(['nope'], []);
    t.running.start();
    expect(t.lists()).toEqual([]);
    expect(t.running.snapshot()).toEqual([]);
  });

  it('does not publish for a chat this host does not hold', () => {
    const t = setup();
    t.sources.agents = [agent('a')];
    t.running.changed('nope');
    expect(t.lists()).toEqual([]);
  });

  it('folds quiet progress into one publish per window, and an ordinary change flushes it', () => {
    vi.useFakeTimers();
    const t = setup(1000);
    t.sources.watches = [watch('w')];
    t.running.changed('c1');
    t.sources.watches = [watch('w', { detail: '10%' })];
    t.running.changed('c1', { quiet: true });
    t.sources.watches = [watch('w', { detail: '20%' })];
    t.running.changed('c1', { quiet: true });
    expect(t.lists()).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(t.lists()).toHaveLength(2);
    expect(t.lists().at(-1)?.items[0]).toMatchObject({ detail: '20%' });
    t.sources.watches = [watch('w', { detail: '30%' })];
    t.running.changed('c1', { quiet: true });
    t.sources.watches = [ended(watch('w'), 40)];
    t.running.changed('c1');
    vi.advanceTimersByTime(2000);
    expect(t.lists()).toHaveLength(3);
  });

  it('routes a stop to the owner of the item, and refuses what cannot be stopped', async () => {
    const t = setup();
    t.sources.agents = [agent('a')];
    t.sources.watches = [watch('w')];
    t.sources.strays = [proc('p'), ended(proc('gone'), 5)];
    await t.running.stop('c1', 'a');
    await t.running.stop('c1', 'w');
    await t.running.stop('c1', 'p');
    expect(t.stops).toEqual(['agent:a', 'watch:w', 'process:p']);
    await expect(t.running.stop('c1', 'gone')).rejects.toThrow(/nothing running/);
    await expect(t.running.stop('c1', 'missing')).rejects.toThrow(/nothing running/);
    await expect(t.running.stop('nope', 'a')).rejects.toThrow();
  });
});
