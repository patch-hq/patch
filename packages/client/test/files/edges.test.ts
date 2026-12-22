import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  parentOf,
  isUnder,
  MAX_CACHED_FILES,
  pinsOf,
  useDirStore,
  useFilesStore,
  usePins,
  usePreferencesStore,
  useSearchStore,
  setPinned,
  restoreNav,
  useNavStore,
} from '../../src/index.js';
import { memory, wire } from '../memory.js';

const list = vi.spyOn(api, 'hostFilesList');
const status = vi.spyOn(api, 'hostFileStatus');
const read = vi.spyOn(api, 'hostFileRead');
const write = vi.spyOn(api, 'hostFileWrite');

beforeEach(() => {
  vi.clearAllMocks();
  wire.reset();
  memory.clear();
  useDirStore.getState()._reset();
  useFilesStore.getState()._reset();
  useSearchStore.getState()._reset();
});

describe('paths', () => {
  it('finds the folder of a path, with the root holding itself and its direct children', () => {
    expect(parentOf('/a/b')).toBe('/a');
    expect(parentOf('/a')).toBe('/');
    expect(parentOf('/')).toBe('/');
  });

  it('puts everything under the root folder', () => {
    expect(isUnder('/x/y', '/')).toBe(true);
    expect(isUnder('/x/y', '/x')).toBe(true);
    expect(isUnder('/xy', '/x')).toBe(false);
  });
});

describe('pins', () => {
  it('reads the pins of a host, empty when there are none', () => {
    expect(pinsOf(undefined, 'h')).toEqual([]);
    expect(pinsOf({ h: ['/a'] }, 'h')).toEqual(['/a']);
  });

  it('follows the setting in a component', () => {
    usePreferencesStore.setState({ preferences: { filePins: { h: ['/a'] } } } as never);
    let seen: readonly string[] = [];
    const Probe = () => {
      seen = usePins('h');
      return null;
    };
    act(() => void create(createElement(Probe)));
    expect(seen).toEqual(['/a']);
  });
});

describe('pins before the settings are held', () => {
  it('pins into an empty setting', async () => {
    const update = vi.fn(async () => {});
    usePreferencesStore.setState({ preferences: null, update } as never);
    await setPinned('h', '/a', true);
    expect(update).toHaveBeenCalledWith({ filePins: { h: ['/a'] } });
  });
});

describe('kept places', () => {
  it('starts empty when nothing was kept', () => {
    restoreNav();
    expect(useNavStore.getState()).toMatchObject({ recents: {}, location: {} });
  });

  it('reads what was kept with parts missing as empty parts', () => {
    memory.set('patch.files.nav.v1', '{}');
    restoreNav();
    expect(useNavStore.getState()).toMatchObject({ recents: {}, location: {} });
    memory.set('patch.files.nav.v1', '{"location":{"h":"/a"}}');
    restoreNav();
    expect(useNavStore.getState()).toMatchObject({ recents: {}, location: { h: '/a' } });
    memory.set('patch.files.nav.v1', '{"recents":{"h":["/a"]}}');
    restoreNav();
    expect(useNavStore.getState()).toMatchObject({ recents: { h: ['/a'] }, location: {} });
  });
});

describe('reading what is held', () => {
  it('reading an unchanged file again settles it without touching what is shown', async () => {
    read.mockResolvedValue({ path: '/p/a.md', content: 'x', size: 1, version: 'v' });
    await useFilesStore.getState().open('h', '/p/a.md');
    await useFilesStore.getState().open('h', '/p/a.md');
    expect(useFilesStore.getState().files['h\n/p/a.md']).toMatchObject({
      content: 'x',
      loading: false,
      error: null,
    });
  });
});

describe('writes in flight', () => {
  const opened = async () => {
    read.mockResolvedValue({ path: '/p/a.md', content: 'x', size: 1, version: 'v1' });
    await useFilesStore.getState().open('h', '/p/a.md');
    useFilesStore.getState().edit('h', '/p/a.md', () => 'y');
  };

  it('a second save while one is running is the same save', async () => {
    await opened();
    let done!: (r: never) => void;
    write.mockReturnValueOnce(new Promise((r) => (done = r)));
    const a = useFilesStore.getState().save('h', '/p/a.md');
    const b = useFilesStore.getState().save('h', '/p/a.md');
    expect(b).toBe(a);
    done({ path: '/p/a.md', size: 1, version: 'v2' } as never);
    await a;
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('a save that lands after the file was forgotten changes nothing', async () => {
    await opened();
    let done!: (r: never) => void;
    write.mockReturnValueOnce(new Promise((r) => (done = r)));
    const saving = useFilesStore.getState().save('h', '/p/a.md');
    useFilesStore.getState()._reset();
    done({ path: '/p/a.md', size: 1, version: 'v2' } as never);
    await saving;
    expect(useFilesStore.getState().files).toEqual({});
  });

  it('a read that fails after the file was evicted is dropped, and a bare rejection keeps its text', async () => {
    let fail!: (e: unknown) => void;
    read.mockReturnValueOnce(new Promise((_, r) => (fail = r)));
    const first = useFilesStore.getState().open('h', '/p/first.md');
    read.mockImplementation(async (_h, path) => ({ path, content: 'x', size: 1, version: 'v' }));
    for (let i = 0; i <= MAX_CACHED_FILES; i++)
      await useFilesStore.getState().open('h', `/p/${i}.md`);
    fail('gone');
    await first;
    expect(useFilesStore.getState().files['h\n/p/first.md']).toBeUndefined();
    read.mockRejectedValueOnce('bare');
    await useFilesStore.getState().open('h', '/p/other.md');
    expect(useFilesStore.getState().files['h\n/p/other.md']!.error).toBe('bare');
  });
});

describe('refresh', () => {
  it('reads every held folder and changed list again', async () => {
    list.mockResolvedValue({ path: '/r', parent: '/', entries: [] });
    status.mockResolvedValue({ path: '/r', repo: true, changed: [] });
    await useDirStore.getState().list('h', '/r');
    await useDirStore.getState().loadMarks('h', '/r');
    list.mockClear();
    status.mockClear();
    useDirStore.getState().refreshAll();
    expect(list).toHaveBeenCalledWith('h', '/r');
    expect(status).toHaveBeenCalledWith('h', '/r');
  });

  it('drops a read that lands after the file was evicted to make room', async () => {
    let reply!: (r: never) => void;
    read.mockReturnValueOnce(new Promise((r) => (reply = r)));
    const first = useFilesStore.getState().open('h', '/p/first.md');
    read.mockImplementation(async (_h, path) => ({ path, content: 'x', size: 1, version: 'v' }));
    for (let i = 0; i <= MAX_CACHED_FILES; i++)
      await useFilesStore.getState().open('h', `/p/${i}.md`);
    expect(useFilesStore.getState().files['h\n/p/first.md']).toBeUndefined();
    reply({ path: '/p/first.md', content: 'x', size: 1, version: 'v' } as never);
    await first;
    expect(useFilesStore.getState().files['h\n/p/first.md']).toBeUndefined();
  });
});

describe('listing failures', () => {
  it('keeps the text of whatever a failed read threw', async () => {
    list.mockRejectedValueOnce('gone');
    await useDirStore.getState().list('h', '/r');
    expect(useDirStore.getState().lists['h\n/r']!.error).toBe('gone');
  });
});

describe('search end', () => {
  it('says why a failed search failed, or that it did not say', () => {
    const s = useSearchStore.getState();
    s.start({ hostId: 'h', root: '/r', kind: 'content', query: 'q' });
    const { searchId } = useSearchStore.getState().content;
    s.ingest({ type: 'patch.host_search.done', searchId: searchId!, ok: false });
    expect(useSearchStore.getState().content.error).toBe('search failed');
  });
});
