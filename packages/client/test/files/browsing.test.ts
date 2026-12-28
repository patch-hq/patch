import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  CHANGES_MAX,
  RECENT_FILES_MAX,
  restoreNav,
  pathMoved,
  setFavourite,
  useChangesStore,
  useDirStore,
  useNavStore,
  usePlacesStore,
  usePreferencesStore,
  type AccountPreferences,
} from '../../src/index.js';
import { memory } from '../memory.js';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

const list = vi.spyOn(api, 'hostFilesList');
const status = vi.spyOn(api, 'hostFileStatus');
const places = vi.spyOn(api, 'hostFilePlaces');
const recent = vi.spyOn(api, 'hostFileRecent');

const H = 'h1';
const dirs = () => useDirStore.getState();
const answer = (path: string, names: string[]) => ({
  path,
  parent: '/',
  entries: names.map((name) => ({ name, type: 'file' as const })),
});

beforeEach(() => {
  vi.clearAllMocks();
  dirs()._reset();
  useChangesStore.getState()._reset();
  useNavStore.getState()._reset();
  usePlacesStore.getState()._reset();
  memory.clear();
});

describe('folder listings', () => {
  it('shows the held listing while it reads again, and keeps it when the read fails', async () => {
    list.mockResolvedValueOnce(answer('/p', ['a']));
    await dirs().list(H, '/p');
    let reply!: (r: ReturnType<typeof answer>) => void;
    list.mockReturnValueOnce(new Promise((r) => (reply = r)));
    const again = dirs().list(H, '/p');
    expect(dirs().lists[`${H}\n/p`]).toMatchObject({ loading: true });
    expect(dirs().lists[`${H}\n/p`]!.entries.map((e) => e.name)).toEqual(['a']);
    reply(answer('/p', ['a', 'b']));
    await again;
    expect(dirs().lists[`${H}\n/p`]!.entries).toHaveLength(2);
    list.mockRejectedValueOnce(new Error('offline'));
    await dirs().list(H, '/p');
    expect(dirs().lists[`${H}\n/p`]).toMatchObject({ error: 'offline', loading: false });
    expect(dirs().lists[`${H}\n/p`]!.entries).toHaveLength(2);
  });

  it('holds a 10,000-entry folder', async () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `f${i}`);
    list.mockResolvedValueOnce(answer('/big', names));
    await dirs().list(H, '/big');
    expect(dirs().lists[`${H}\n/big`]!.entries).toHaveLength(10_000);
  });

  it('a change reads again only the folders that were looked at', async () => {
    list.mockResolvedValue(answer('/p', ['a']));
    await dirs().list(H, '/p');
    list.mockClear();
    dirs().invalidate(H, '/p/new.md');
    dirs().invalidate(H, '/elsewhere/x.md');
    dirs().invalidate('h2', '/p/new.md');
    expect(list.mock.calls).toEqual([[H, '/p']]);
  });
});

describe('changed marks', () => {
  it('holds the changed paths and reads them again when a file under the root changes', async () => {
    status.mockResolvedValue({ path: '/r', repo: true, changed: ['/r/a.ts'] });
    await dirs().loadMarks(H, '/r');
    expect(dirs().marks[`${H}\n/r`]).toEqual({
      repo: true,
      changed: new Set(['/r/a.ts']),
      truncated: false,
    });
    status.mockClear();
    dirs().invalidate(H, '/r/sub/b.ts');
    dirs().invalidate(H, '/other/c.ts');
    expect(status).toHaveBeenCalledTimes(1);
  });

  it('answers a burst of changes with one read in flight and one after', async () => {
    let first!: (r: { path: string; repo: boolean; changed: string[] }) => void;
    status.mockReturnValueOnce(new Promise((r) => (first = r)));
    status.mockResolvedValueOnce({ path: '/r', repo: true, changed: ['/r/b'] });
    const loading = dirs().loadMarks(H, '/r');
    void dirs().loadMarks(H, '/r');
    void dirs().loadMarks(H, '/r');
    first({ path: '/r', repo: true, changed: ['/r/a'] });
    await loading;
    expect(status).toHaveBeenCalledTimes(2);
    expect(dirs().marks[`${H}\n/r`]!.changed).toEqual(new Set(['/r/b']));
  });

  it('marks nothing outside a repository', async () => {
    status.mockResolvedValue({ path: '/r', repo: false });
    await dirs().loadMarks(H, '/r');
    expect(dirs().marks[`${H}\n/r`]).toMatchObject({ repo: false, changed: new Set() });
  });
});

describe('places and favourites', () => {
  it('holds the places of each host', async () => {
    places.mockResolvedValueOnce({
      home: '/h',
      places: [{ kind: 'home', label: 'Home', path: '/h' }],
    });
    await usePlacesStore.getState().load(H);
    expect(usePlacesStore.getState().byHost[H]!.home).toBe('/h');
  });

  const settings = (over: object) => {
    const update = vi.fn(async () => {});
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...over } as AccountPreferences,
      update,
    });
    return update;
  };

  it('writes a favourite folder and a favourite file to their own settings, per host', async () => {
    const update = settings({ filePins: { h2: ['/x'] } });
    await setFavourite(H, '/p', 'dir', true);
    expect(update).toHaveBeenLastCalledWith({ filePins: { h2: ['/x'], [H]: ['/p'] } });
    await setFavourite(H, '/p/a.md', 'file', true);
    expect(update).toHaveBeenLastCalledWith({ favouriteFiles: { [H]: ['/p/a.md'] } });
  });

  it('writes nothing when it is already so, and removes one', async () => {
    const update = settings({ filePins: { [H]: ['/p'] } });
    await setFavourite(H, '/p', 'dir', true);
    await setFavourite(H, '/q', 'dir', false);
    expect(update).not.toHaveBeenCalled();
    await setFavourite(H, '/p', 'dir', false);
    expect(update).toHaveBeenCalledWith({ filePins: { [H]: [] } });
  });

  it('recent files follow a rename, once each, and go with a delete', async () => {
    const nav = () => useNavStore.getState();
    for (const path of ['/r/x.md', '/r/a/one.md', '/r/b/one.md']) nav().noteOpened('h9', path);
    await pathMoved('h9', '/r/a', '/r/b');
    expect(nav().recents['h9']).toEqual(['/r/b/one.md', '/r/x.md']);
    await pathMoved('h9', '/r/x.md', null);
    expect(nav().recents['h9']).toEqual(['/r/b/one.md']);
    await pathMoved('h8', '/r', null);
    expect(nav().recents['h8']).toEqual([]);
  });

  it('a renamed folder takes its own favourite and those inside it, and no lookalike', async () => {
    const update = settings({
      filePins: { [H]: ['/p', '/pq'], h2: ['/p'] },
      favouriteFiles: { [H]: ['/p/a.md', '/z'] },
    });
    await pathMoved(H, '/p', '/new');
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      filePins: { [H]: ['/new', '/pq'], h2: ['/p'] },
      favouriteFiles: { [H]: ['/new/a.md', '/z'] },
    });
  });

  it('a deleted file is dropped, and one that is no favourite writes nothing', async () => {
    const update = settings({ favouriteFiles: { [H]: ['/a', '/b'] } });
    await pathMoved(H, '/c', null);
    expect(update).not.toHaveBeenCalled();
    await pathMoved(H, '/a', null);
    expect(update).toHaveBeenCalledWith({ favouriteFiles: { [H]: ['/b'] } });
  });
});

describe('the folder trail', () => {
  const nav = () => useNavStore.getState();
  const paths = () => nav().trail.map((s) => s.path);

  it('grows by folder, cuts back to a folder, and an empty cut is the top level', () => {
    for (const p of ['/a', '/a/b', '/a/b/c']) nav().trailPush(H, p);
    nav().trailCutTo(1);
    expect(paths()).toEqual(['/a', '/a/b']);
    nav().trailCutTo(-1);
    expect(nav().trail).toEqual([]);
  });

  it('keeps scroll in memory and saves it with the next change; survives a restart', () => {
    nav().trailPush(H, '/a');
    nav().trailSetTop(0, 80);
    nav().trailPush(H, '/a/b');
    useNavStore.setState({ trail: [] });
    restoreNav();
    expect(nav().trail).toEqual([
      { hostId: H, path: '/a', top: 80 },
      { hostId: H, path: '/a/b', top: 0 },
    ]);
  });

  it('follows a rename, and ends at a folder that was deleted or replaced', async () => {
    for (const p of ['/a', '/a/b', '/a/b/c']) nav().trailPush(H, p);
    nav().trailPush('h2', '/a/b');
    await pathMoved(H, '/a', '/z');
    expect(paths()).toEqual(['/z', '/z/b', '/z/b/c', '/a/b']);
    await pathMoved(H, '/z/b', null);
    expect(paths()).toEqual(['/z']);
  });

  it('loads a value stored before the trail existed, and drops a damaged trail loudly', () => {
    memory.set(
      'patch.files.nav.v1',
      JSON.stringify({ last: { hostId: H, path: '/a', kind: 'dir' }, host: H }),
    );
    restoreNav();
    expect(nav().trail).toEqual([]);
    expect(nav().host).toBe(H);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    memory.set('patch.files.nav.v1', JSON.stringify({ trail: [{ path: 1 }] }));
    restoreNav();
    expect(nav().trail).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});

describe('recents and the remembered folder', () => {
  it('keeps recent edits folded until opened, and as they were left after a restart', () => {
    useNavStore.getState()._reset();
    expect(useNavStore.getState().recentEditsOpen).toBe(false);
    useNavStore.getState().setRecentEditsOpen(true);
    useNavStore.setState({ recentEditsOpen: false });
    restoreNav();
    expect(useNavStore.getState().recentEditsOpen).toBe(true);
  });

  it('lists the latest first, once each, up to the limit', () => {
    const nav = useNavStore.getState();
    for (let i = 0; i < RECENT_FILES_MAX + 5; i++) nav.noteOpened(H, `/p/f${i}`);
    nav.noteOpened(H, '/p/f10');
    const held = useNavStore.getState().recents[H]!;
    expect(held).toHaveLength(RECENT_FILES_MAX);
    expect(held[0]).toBe('/p/f10');
    expect(held.filter((p) => p === '/p/f10')).toHaveLength(1);
  });

  it('survives a restart, per host', () => {
    useNavStore.getState().noteOpened(H, '/p/a');
    useNavStore.getState().setLocation(H, '/p');
    useNavStore.getState().trailPush(H, '/p');
    useNavStore.getState().setHost(H);
    useNavStore.getState()._reset();
    restoreNav();
    expect(useNavStore.getState()).toMatchObject({
      recents: { [H]: ['/p/a'] },
      location: { [H]: '/p' },
      trail: [{ hostId: H, path: '/p', top: 0 }],
      host: H,
    });
  });

  it('says so and starts empty when what was kept is unreadable', () => {
    memory.set('patch.files.nav.v1', '{not json');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    restoreNav();
    expect(error).toHaveBeenCalled();
    expect(useNavStore.getState().recents).toEqual({});
    expect(memory.has('patch.files.nav.v1')).toBe(false);
    error.mockRestore();
  });
});

describe('the Changed list', () => {
  const change = (path: string, state: 'editing' | 'done' = 'done', at = 1) => ({
    path,
    chatId: 'c1',
    state,
    at,
  });

  it('is seeded from the host and keeps one entry per path, newest first', async () => {
    recent.mockResolvedValueOnce({ changes: [change('/a'), change('/b')] });
    await useChangesStore.getState().load(H);
    useChangesStore.getState().note(H, change('/b', 'editing', 5));
    expect(useChangesStore.getState().byHost[H]).toEqual([
      change('/b', 'editing', 5),
      change('/a'),
    ]);
  });

  it('keeps no more than the host does', () => {
    for (let i = 0; i < CHANGES_MAX + 10; i++) useChangesStore.getState().note(H, change(`/f${i}`));
    expect(useChangesStore.getState().byHost[H]).toHaveLength(CHANGES_MAX);
    expect(useChangesStore.getState().byHost[H]![0]!.path).toBe(`/f${CHANGES_MAX + 9}`);
  });
});
