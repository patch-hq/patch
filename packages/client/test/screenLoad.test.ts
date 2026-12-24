import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOAD_WAITING_WORDS,
  api,
  combineViews,
  createLoad,
  loadView,
  hostBack,
  isNotReached,
  noAnswer,
  reworded,
  useOnHostBack,
  watchHostReturns,
  useChatHistoryView,
  useChatLookup,
  RESIDENT_CHATS,
  useChatStore,
  useHostAway,
  usePresenceStore,
  usePushWait,
  useScreenLoad,
  waitWords,
  type ChatLookup,
} from '../src/index.js';
import { device } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: ReturnType<typeof create>[] = [];
function mount<T>(use: () => T): { now: () => T; unmount(): void } {
  let current!: T;
  const Probe = (): null => {
    current = use();
    return null;
  };
  let tree!: ReturnType<typeof create>;
  act(() => void (tree = create(createElement(Probe))));
  roots.push(tree);
  return { now: () => current, unmount: () => act(() => tree.unmount()) };
}
const flush = (): Promise<void> =>
  act(async () => void (await new Promise((r) => setTimeout(r, 0))));

beforeEach(() => {
  useChatStore.getState()._reset();
  usePresenceStore.getState().setConnection('connected');
});
afterEach(() => {
  device.shown = null;
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  vi.restoreAllMocks();
});

describe('waiting', () => {
  it('a down link with nothing held is waiting, ahead of loading and failed; a value is still shown', () => {
    const idle = { hasValue: false, pending: true, error: 'x', slow: true, linkDown: true };
    expect(loadView(idle)).toBe('waiting');
    expect(loadView({ ...idle, hasValue: true })).toBe('shown');
  });
  it('combines views, the link first', () => {
    expect(combineViews()).toBe('shown');
    expect(combineViews('shown', 'loading', 'slow')).toBe('slow');
    expect(combineViews('failed', 'slow')).toBe('failed');
    expect(combineViews('failed', 'waiting', 'loading')).toBe('waiting');
  });
  it('has words for each wait', () => {
    expect(waitWords('waiting')).toBe(LOAD_WAITING_WORDS);
    expect(waitWords('slow')).toBe('Still loading');
    expect(waitWords('loading', 'Loading tasks…')).toBe('Loading tasks…');
  });
  it('a push wait says loading, then waiting once the link is down', () => {
    const p = mount(() => usePushWait());
    expect(p.now()).toBe('Loading…');
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(p.now()).toBe(LOAD_WAITING_WORDS);
  });
});

describe('createLoad', () => {
  it('keeps one ask out, replaces it on retry, and drops everything', async () => {
    const asks: Array<(v: string) => void> = [];
    const load = createLoad<string>(() => new Promise((r) => asks.push(r)));
    void load.refresh();
    void load.refresh();
    expect(asks).toHaveLength(1);
    const second = load.retry();
    expect(asks).toHaveLength(2);
    asks[0]!('old');
    asks[1]!('new');
    await second;
    expect(load.use.getState().value).toBe('new');
    load.drop();
    expect(load.use.getState().value).toBeUndefined();
  });
  it('says why an ask failed', async () => {
    const load = createLoad<string>(() => Promise.reject(new Error('no')));
    await load.refresh();
    expect(load.use.getState().error).toBe('no');
  });
});

describe('useScreenLoad', () => {
  it('asks when the screen opens, shows the value, and asks nothing for a null key', async () => {
    const read = vi.fn(async () => 'v');
    const s = mount(() => useScreenLoad('k', read));
    expect(s.now().view).toBe('loading');
    await flush();
    expect(s.now()).toMatchObject({ value: 'v', view: 'shown' });
    const none = vi.fn(async () => 'v');
    mount(() => useScreenLoad(null, none));
    expect(none).not.toHaveBeenCalled();
  });
  it('is waiting while the link is down, and fills in when it is back', async () => {
    usePresenceStore.getState().setConnection('offline');
    let up = false;
    const read = vi.fn(async () => {
      if (!up) throw noAnswer(new TypeError('Failed to fetch'));
      return 'v';
    });
    const s = mount(() => useScreenLoad('k', read));
    await flush();
    expect(s.now().view).toBe('waiting');
    up = true;
    act(() => usePresenceStore.getState().setConnection('connected'));
    await flush();
    await flush();
    expect(s.now().value).toBe('v');
  });
  it('fails with Retry for an answer that refuses', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('403')).mockResolvedValue('v');
    const s = mount(() => useScreenLoad('k', read));
    await flush();
    expect(s.now()).toMatchObject({ view: 'failed', error: '403' });
    await act(async () => void (await s.now().retry()));
    expect(s.now().value).toBe('v');
  });
});

describe('a chat lookup that waits', () => {
  it('is looking with a waiting view while the link is down', async () => {
    usePresenceStore.getState().setConnection('offline');
    vi.spyOn(api, 'getChat').mockRejectedValue(new TypeError('Failed to fetch'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let lookup!: ChatLookup;
    mount(() => (lookup = useChatLookup('c9')));
    await flush();
    expect(lookup).toMatchObject({ phase: 'looking', view: 'waiting' });
    act(() => usePresenceStore.getState().setConnection('connected'));
    await flush();
    expect(lookup).toMatchObject({ phase: 'failed' });
    if (lookup.phase === 'failed') lookup.retry();
  });
});

describe('a chat history first page', () => {
  it('waits for the link, is shown once answered, and says why it was refused', () => {
    usePresenceStore.getState().setConnection('offline');
    const h = mount(() => useChatHistoryView('c1'));
    expect(h.now().view).toBe('waiting');
    act(() => usePresenceStore.getState().setConnection('connected'));
    act(() => useChatStore.getState().setReplaying('c1', true));
    act(() => useChatStore.getState().setReplaying('c1', false));
    expect(h.now().view).toBe('shown');
    act(() => useChatStore.getState().noteHistoryFailed('c1', 'refused'));
    expect(h.now()).toEqual({ view: 'failed', error: 'refused' });
    act(() => useChatStore.getState().setReplaying('c1', true));
    expect(h.now().error).toBeNull();
  });
});

describe('a chat history first page that was answered, then left memory', () => {
  const answerEmpty = (id: string): void => {
    useChatStore.setState({ timelines: { ...useChatStore.getState().timelines, [id]: [] } });
    useChatStore.getState().setReplaying(id, true);
    useChatStore.getState().setReplaying(id, false);
  };

  it('is loading again, then waiting, once its transcript is evicted and reopened with the link down', () => {
    device.shown = new Set();
    const h = mount(() => useChatHistoryView('c0'));
    act(() => answerEmpty('c0'));
    expect(h.now().view).toBe('shown');
    act(() => {
      for (let i = 1; i <= RESIDENT_CHATS + 1; i++) useChatStore.getState().show(`e${i}`);
    });
    expect(useChatStore.getState().timelines['c0']).toBeUndefined();
    expect(h.now().view).toBe('loading');
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(h.now().view).toBe('waiting');
  });

  it('is answered by the feed alone, which the screen never asked for', () => {
    const h = mount(() => useChatHistoryView('c6'));
    expect(h.now().view).toBe('loading');
    act(() => useChatStore.getState().setReplaying('c6', false));
    expect(h.now().view).toBe('shown');
    act(() => useChatStore.getState().setReplaying('c6', false));
    expect(h.now().view).toBe('shown');
  });

  it('is not known to be empty after a restart, until the replay is answered', () => {
    const h = mount(() => useChatHistoryView('c3'));
    act(() => answerEmpty('c3'));
    act(() => useChatStore.getState().clearTimeline('c3', true));
    expect(h.now().view).toBe('loading');
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(h.now().view).toBe('waiting');
    act(() => usePresenceStore.getState().setConnection('connected'));
    act(() => useChatStore.getState().setReplaying('c3', true));
    act(() => useChatStore.getState().setReplaying('c3', false));
    expect(h.now().view).toBe('shown');
  });

  it('stays empty after /clear, which empties the view only', () => {
    const h = mount(() => useChatHistoryView('c4'));
    act(() => answerEmpty('c4'));
    act(() => useChatStore.getState().clearTimeline('c4'));
    expect(h.now().view).toBe('shown');
  });

  it('goes with a chat that is removed', () => {
    act(() => answerEmpty('c5'));
    act(() => void useChatStore.getState().removeChat('c5'));
    expect(useChatStore.getState().answered['c5']).toBeUndefined();
  });
});

describe('a chat history that holds entries', () => {
  it('is shown at once, before the server has answered', () => {
    const h = mount(() => useChatHistoryView('c2'));
    expect(h.now().view).toBe('loading');
    act(() => useChatStore.setState({ timelines: { c2: [{ seq: 1 } as never] } }));
    expect(h.now().view).toBe('shown');
  });
});

describe('a host that is away', () => {
  it('is said only while the link is up', () => {
    const h = mount(() => useHostAway('h1'));
    expect(h.now()).toBeNull();
    act(() => {
      usePresenceStore.getState().setHostOnline('h1', false);
    });
    expect(h.now()).toBe('This host is offline');
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(h.now()).toBeNull();
  });
});

describe('a failure put into words', () => {
  it('stays askable again only if the original got no answer', () => {
    expect(isNotReached(reworded(noAnswer(new TypeError('x')), 'words'))).toBe(true);
    expect(isNotReached(reworded(new Error('x'), 'words'))).toBe(false);
    expect(reworded(new Error('x'), 'words').message).toBe('words');
  });
});

describe('a host that returns', () => {
  it('is stated once per return and heard by the screen that asked for that host', () => {
    watchHostReturns();
    watchHostReturns();
    const heard = vi.fn();
    mount(() => useOnHostBack('h9', heard));
    const other = vi.fn();
    mount(() => useOnHostBack('h8', other));
    act(() => usePresenceStore.getState().setHostOnline('h9', false));
    expect(heard).not.toHaveBeenCalled();
    act(() => usePresenceStore.getState().setHostOnline('h9', true));
    act(() => usePresenceStore.getState().setHostOnline('h9', true));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    act(() => hostBack.emit('h9'));
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
