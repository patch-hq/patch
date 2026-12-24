// The Files screens (spec/15 § Files): the tab's top level, a folder, and a file.

import {
  api,
  useChangesStore,
  useDirStore,
  useFilesStore,
  useNavStore,
  usePlacesStore,
  usePreferencesStore,
  usePresenceStore,
} from '@patch/client';
import type { HostFilesEntry } from '@patch/wire';
import React from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import FilesTab from '../app/(tabs)/files';
import FileScreen from '../app/files/file';
import FolderScreen from '../app/files/folder';
import { FileMenu } from '../src/components/files/FileMenu';
import { FolderMenu } from '../src/components/files/FolderMenu';
import { EDITOR_PAGE } from '../src/lib/editorPage';
import { resetReopen } from '../src/lib/useReopenLast';
import { useUiStore } from '../src/stores/uiStore';
import { __resetRouterMock, __setLocalSearchParams, routerMock } from './stubs/expo-router';
import { __injected, __resetWebView } from './stubs/webview';
import {
  actSync,
  byTestId,
  findAllHost,
  findHost,
  flush,
  queryHost,
  renderRN,
} from './testUtils/render';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';

const H = 'h1';

beforeEach(() => {
  resetHosts();
  __resetRouterMock();
  __resetWebView();
  resetReopen();
  useDirStore.getState()._reset();
  useFilesStore.getState()._reset();
  useNavStore.getState()._reset();
  usePlacesStore.getState()._reset();
  useChangesStore.getState()._reset();
  usePreferencesStore.setState({ preferences: null });
  reportHost(H, { hostName: 'home server' });
  vi.spyOn(api, 'hostFilePlaces').mockResolvedValue({
    home: '/home/tom',
    places: [{ kind: 'skills', label: 'Skills', path: '/home/tom/.claude/skills' }],
  });
  vi.spyOn(api, 'hostFileRecent').mockResolvedValue({ changes: [] });
  vi.spyOn(api, 'hostFileStatus').mockResolvedValue({
    path: '/p',
    repo: true,
    changed: ['/p/src/a.ts'],
  });
});
afterEach(() => vi.restoreAllMocks());

const entries = (n: number): HostFilesEntry[] =>
  Array.from({ length: n }, (_, i) => ({ name: `f${i}.txt`, type: 'file' as const, size: i }));

describe('the folder screen', () => {
  const open = async (path: string, list: HostFilesEntry[]) => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({ path, parent: null, entries: list });
    __setLocalSearchParams({ hostId: H, path });
    const r = renderRN(<FolderScreen />);
    await flush();
    return r;
  };

  it('lists folders first, marks what changed, and opens an entry as the next screen', async () => {
    const r = await open('/p', [
      { name: 'b.md', type: 'file', size: 2048 },
      { name: 'src', type: 'dir' },
    ]);
    const names = findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('entry-')).map(
      (i) => i.props.testID,
    );
    expect(names).toEqual(['entry-src', 'entry-b.md']);
    expect(queryHost(r.root, byTestId('file-changed'))).not.toBeNull();
    actSync(() => findHost(r.root, byTestId('entry-src')).props.onPress());
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/folder',
      params: { hostId: H, path: '/p/src' },
    });
    actSync(() => findHost(r.root, byTestId('entry-b.md')).props.onPress());
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/file',
      params: { hostId: H, path: '/p/b.md' },
    });
  });

  it('walks up from any segment of the path, / included', async () => {
    const r = await open('/home/tom/p', []);
    actSync(() => findHost(r.root, byTestId('crumb-/')).props.onPress());
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/folder',
      params: { hostId: H, path: '/' },
    });
  });

  it('remembers where it is, for the tab to reopen', async () => {
    await open('/p', []);
    expect(useNavStore.getState().last).toEqual({ hostId: H, path: '/p', kind: 'dir' });
    expect(useNavStore.getState().location[H]).toBe('/p');
  });

  it('virtualises a folder of ten thousand entries', async () => {
    const r = await open('/big', entries(10_000));
    const list = findHost(r.root, byTestId('folder-list'));
    expect(list.props.getItemLayout).toBeTypeOf('function');
    expect(list.props.initialNumToRender).toBeLessThan(50);
  });

  it('says why a folder could not be read, and reads it again on tap', async () => {
    vi.spyOn(api, 'hostFilesList').mockRejectedValue(new Error('permission denied'));
    __setLocalSearchParams({ hostId: H, path: '/root' });
    const r = renderRN(<FolderScreen />);
    await flush();
    expect(textOf(r)).toContain('permission denied');
    actSync(() => findHost(r.root, byTestId('not-loaded-retry')).props.onPress());
    expect(api.hostFilesList).toHaveBeenCalledTimes(2);
  });

  it('waits for the link, not failing, and fills in by itself when it is back', async () => {
    usePresenceStore.getState().setConnection('offline');
    const list = vi.spyOn(api, 'hostFilesList').mockRejectedValue(new Error('Failed to fetch'));
    __setLocalSearchParams({ hostId: H, path: '/root' });
    const r = renderRN(<FolderScreen />);
    await flush();
    expect(textOf(r)).toContain("Opens when you're back online");
    expect(queryHost(r.root, byTestId('not-loaded-retry'))).toBeNull();
    list.mockResolvedValue({ path: '/root', parent: null, entries: entries(2) });
    usePresenceStore.getState().setConnection('connected');
    useDirStore.getState().refreshAll();
    await flush();
    expect(textOf(r)).toContain('f0.txt');
  });

  it('says a host that is away is offline, which is not the phone being offline', async () => {
    reportHost(H, { hostName: 'home server' }, false);
    usePresenceStore.getState().setConnection('connected');
    vi.spyOn(api, 'hostFilesList').mockRejectedValue(new Error('host offline'));
    __setLocalSearchParams({ hostId: H, path: '/root' });
    const r = renderRN(<FolderScreen />);
    await flush();
    expect(textOf(r)).toContain('home server is offline');
    expect(textOf(r)).not.toContain('back online');
  });
});

describe('the Files tab', () => {
  it('shows recent files and places for the online host', async () => {
    useNavStore.getState().noteOpened(H, '/home/tom/.claude/skills/buy/SKILL.md');
    const r = renderRN(<FilesTab />);
    await flush();
    const text = textOf(r);
    expect(text).toContain('home server');
    expect(text).toContain('SKILL.md');
    expect(text).toContain('~/.claude/skills/buy');
    expect(text).toContain('Skills');
  });

  it('folds what agents edited until its heading is tapped, then shows the chat and when', async () => {
    vi.spyOn(api, 'hostFileRecent').mockResolvedValue({
      changes: [{ path: '/p/stops.ts', chatId: 'c1', state: 'editing', at: Date.now() }],
    });
    const r = renderRN(<FilesTab />);
    await flush();
    expect(textOf(r)).toContain('Recently edited by agents');
    expect(textOf(r)).not.toContain('stops.ts');
    actSync(() => findHost(r.root, byTestId('recent-edits')).props.onPress());
    expect(textOf(r)).toContain('stops.ts');
    expect(textOf(r)).toContain('editing now');
    expect(queryHost(r.root, byTestId('file-live'))).not.toBeNull();
  });

  it('shows favourites, folders before files, and opens each as what it is', async () => {
    usePreferencesStore.setState({
      preferences: { filePins: { [H]: ['/p/src'] }, favouriteFiles: { [H]: ['/p/a.md'] } },
    } as never);
    const r = renderRN(<FilesTab />);
    await flush();
    expect(textOf(r)).toContain('Favourites');
    actSync(() => findHost(r.root, byTestId('favourite-/p/src')).props.onPress());
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/folder',
      params: { hostId: H, path: '/p/src' },
    });
    actSync(() => findHost(r.root, byTestId('favourite-/p/a.md')).props.onPress());
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/file',
      params: { hostId: H, path: '/p/a.md' },
    });
  });

  it('reopens the last folder once, then stays at the top level', async () => {
    useNavStore.getState().setLast({ hostId: H, path: '/p', kind: 'dir' });
    renderRN(<FilesTab />);
    await flush();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/files/folder',
      params: { hostId: H, path: '/p' },
    });
    expect(useNavStore.getState().last).not.toBeNull();
    routerMock.push.mockClear();
    renderRN(<FilesTab />);
    await flush();
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(useNavStore.getState().last).toBeNull();
  });

  it('reopens the last file at the file', async () => {
    useNavStore.getState().setLast({ hostId: H, path: '/p/a.md', kind: 'file' });
    renderRN(<FilesTab />);
    await flush();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/files/file',
      params: { hostId: H, path: '/p/a.md' },
    });
  });

  it('opens a typed path as the folder or file it is', async () => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({ path: '/etc', parent: '/', entries: [] });
    const r = renderRN(<FilesTab />);
    await flush();
    actSync(() => findHost(r.root, byTestId('files-search')).props.onChangeText('/etc'));
    await flush();
    actSync(() => findHost(r.root, byTestId('go-typed')).props.onPress());
    await flush();
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/folder',
      params: { hostId: H, path: '/etc' },
    });
  });

  it('says so when no host is online', async () => {
    resetHosts();
    const r = renderRN(<FilesTab />);
    await flush();
    expect(textOf(r)).toContain('No host online');
  });
});

describe('favourites from the ⋯ menus', () => {
  const settings = (over: object) => {
    const update = vi.fn(async (_patch: object) => {});
    usePreferencesStore.setState({ preferences: over, update } as never);
    return update;
  };
  const tap = (r: ReturnType<typeof renderRN>, id: string) =>
    actSync(() => findHost(r.root, byTestId(id)).props.onPress());
  const menu = (path: string, on: { renamed?: () => void; deleted?: () => void } = {}) =>
    renderRN(
      <FileMenu
        hostId={H}
        path={path}
        onRenamed={on.renamed ?? (() => {})}
        onDeleted={on.deleted ?? (() => {})}
      />,
    );

  it('adds a file, and removes one that is there', () => {
    const update = settings({});
    const r = menu('/p/a.md');
    tap(r, 'file-menu');
    expect(textOf(r)).toContain('Add to favourites');
    tap(r, 'file-menu-favourite');
    expect(update).toHaveBeenLastCalledWith({ favouriteFiles: { [H]: ['/p/a.md'] } });

    const again = settings({ favouriteFiles: { [H]: ['/p/a.md'] } });
    const r2 = menu('/p/a.md');
    tap(r2, 'file-menu');
    expect(textOf(r2)).toContain('Remove from favourites');
    tap(r2, 'file-menu-favourite');
    expect(again).toHaveBeenLastCalledWith({ favouriteFiles: { [H]: [] } });
  });

  it('adds a folder', () => {
    const update = settings({});
    const r = renderRN(<FolderMenu hostId={H} path="/p" onCreated={() => {}} />);
    tap(r, 'folder-menu');
    tap(r, 'folder-menu-favourite');
    expect(update).toHaveBeenLastCalledWith({ filePins: { [H]: ['/p'] } });
  });

  it('a deleted file leaves the favourites', async () => {
    const update = settings({ favouriteFiles: { [H]: ['/p/a.md'] } });
    vi.spyOn(api, 'hostFileDelete').mockResolvedValue(undefined as never);
    const deleted = vi.fn();
    const r = menu('/p/a.md', { deleted });
    tap(r, 'file-menu');
    tap(r, 'file-menu-delete');
    tap(r, 'file-delete-confirm');
    await flush();
    expect(deleted).toHaveBeenCalled();
    expect(update).toHaveBeenLastCalledWith({ favouriteFiles: { [H]: [] } });
  });

  it('says so when a favourite could not be saved', async () => {
    const notice = vi.spyOn(useUiStore.getState(), 'pushNotice');
    settings({}).mockRejectedValue(new Error('offline'));
    const r = menu('/p/a.md');
    tap(r, 'file-menu');
    tap(r, 'file-menu-favourite');
    await flush();
    expect(notice).toHaveBeenCalledWith('Favourites not saved', expect.stringContaining('offline'));
  });
});

describe('the file screen', () => {
  const open = async (path: string) => {
    vi.spyOn(api, 'hostFileRead').mockResolvedValue({
      path,
      content: 'hello',
      size: 5,
      version: 'v1',
    });
    vi.spyOn(api, 'hostFileHead').mockResolvedValue({ path, hasBaseline: true, content: 'hell' });
    __setLocalSearchParams({ hostId: H, path, line: '3' });
    const r = renderRN(<FileScreen />);
    await flush();
    return r;
  };

  it('starts one editor page from the bundle and opens the file in it at the line', async () => {
    const r = await open('/p/a.md');
    expect(findHost(r.root, byTestId('file-editor')).props.source).toEqual({ html: EDITOR_PAGE });
    actSync(() =>
      findHost(r.root, byTestId('file-editor')).props.onMessage({
        nativeEvent: { data: '{"type":"ready"}' },
      }),
    );
    const calls = __injected.join('\n');
    expect(calls).toContain('"type":"theme"');
    expect(calls).toContain('"type":"open"');
    expect(calls).toContain('"doc":"hello"');
    expect(calls).toContain('"line":3');
    expect(calls).toContain('{"type":"baseline","text":"hell"}');
  });

  it('remembers the file, for Recent and for the tab to reopen', async () => {
    await open('/p/a.md');
    expect(useNavStore.getState().recents[H]).toEqual(['/p/a.md']);
    expect(useNavStore.getState().last).toEqual({ hostId: H, path: '/p/a.md', kind: 'file' });
  });

  it('starts autosave when the page reports a change, and reports Saved after', async () => {
    const write = vi
      .spyOn(api, 'hostFileWrite')
      .mockResolvedValue({ path: '/p/a.md', size: 6, version: 'v2' });
    const r = await open('/p/a.md');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const page = findHost(r.root, byTestId('file-editor')).props;
      const send = (m: object) =>
        actSync(() => page.onMessage({ nativeEvent: { data: JSON.stringify(m) } }));
      send({ type: 'ready' });
      send({ type: 'dirty' });
      send({ type: 'text', id: 0, text: 'hello!' });
      await vi.advanceTimersByTimeAsync(1100);
      expect(write).toHaveBeenCalledWith(H, {
        path: '/p/a.md',
        content: 'hello!',
        baseVersion: 'v1',
      });
      expect(textOf(r)).toContain('Saved');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers Keep mine when the disk moved under unsaved text, and saves the text over it', async () => {
    const write = vi
      .spyOn(api, 'hostFileWrite')
      .mockResolvedValue({ path: '/p/a.md', size: 6, version: 'v3' });
    const r = await open('/p/a.md');
    const page = findHost(r.root, byTestId('file-editor')).props;
    const send = (m: object) =>
      actSync(() => page.onMessage({ nativeEvent: { data: JSON.stringify(m) } }));
    send({ type: 'ready' });
    expect(queryHost(r.root, byTestId('file-keep-mine'))).toBeNull();
    send({ type: 'dirty' });
    send({ type: 'text', id: 0, text: 'mine' });
    vi.spyOn(api, 'hostFileRead').mockResolvedValue({
      path: '/p/a.md',
      content: 'theirs',
      size: 6,
      version: 'v2',
    });
    await useFilesStore.getState().invalidate(H, '/p/a.md');
    await flush();
    const keep = findHost(r.root, byTestId('file-keep-mine'));
    actSync(() => keep.props.onPress());
    await flush();
    expect(write).toHaveBeenCalledWith(H, { path: '/p/a.md', content: 'mine', baseVersion: 'v2' });
    expect(queryHost(r.root, byTestId('file-keep-mine'))).toBeNull();
  });

  it('shows an image as an image, with no editor', async () => {
    const r = await open('/p/pic.png');
    expect(queryHost(r.root, byTestId('file-editor'))).toBeNull();
  });
});

function textOf(r: ReturnType<typeof renderRN>): string {
  return JSON.stringify(r.toJSON());
}
