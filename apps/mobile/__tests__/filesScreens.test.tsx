// The Files screens (spec/15 § Files): the tab's top level, a folder, and a file.

import {
  ApiError,
  api,
  useChangesStore,
  useDirStore,
  useFilesStore,
  useNavStore,
  usePlacesStore,
  useTabsStore,
  usePreferencesStore,
  usePresenceStore,
} from '@patch/client';
import type { HostFilesEntry } from '@patch/wire';
import React from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import FilesTab from '../app/(tabs)/files';
import { FileMenu } from '../src/components/files/FileMenu';
import { FolderMenu } from '../src/components/files/FolderMenu';
import { EDITOR_PAGE } from '../src/lib/editorPage';
import { FILES_SUBJECT, openFiles, resetTabs } from './testUtils/tabs';
import { useUiStore } from '../src/stores/uiStore';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { __injected, __resetWebView } from './stubs/webview';
import {
  actAsync,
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
  resetTabs();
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

describe('a folder in the Files tab', () => {
  const open = async (path: string, list: HostFilesEntry[]) => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({ path, parent: null, entries: list });
    useNavStore.getState().trailPush(H, path);
    const r = renderRN(<FilesTab />);
    await flush();
    return r;
  };

  it('lists folders first, marks what changed, and opens a folder on the trail and a file as a tab', async () => {
    const r = await open('/p', [
      { name: 'b.md', type: 'file', size: 2048 },
      { name: 'src', type: 'dir' },
    ]);
    const names = findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('entry-')).map(
      (i) => i.props.testID,
    );
    expect(names).toEqual(['entry-src', 'entry-b.md']);
    expect(queryHost(r.root, byTestId('file-changed'))).not.toBeNull();
    actSync(() => findHost(r.root, byTestId('entry-b.md')).props.onPress());
    expect(openFiles(FILES_SUBJECT)).toEqual([{ kind: 'file', hostId: H, path: '/p/b.md' }]);
    actSync(() => useTabsStore.getState().activate(FILES_SUBJECT, 'first'));
    actSync(() => findHost(r.root, byTestId('entry-src')).props.onPress());
    expect(useNavStore.getState().trail.map((t) => t.path)).toEqual(['/p', '/p/src']);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('walks up from any segment of the path, / included, and returns to a folder already beneath', async () => {
    useNavStore.getState().trailPush(H, '/a/b');
    const r = await open('/a/b/c', []);
    actSync(() => findHost(r.root, byTestId('crumb-/')).props.onPress());
    expect(useNavStore.getState().trail.map((t) => t.path)).toEqual(['/a/b', '/a/b/c', '/']);
    useNavStore.getState().trailCutTo(1);
    await flush();
    actSync(() => findHost(r.root, byTestId('crumb-/a/b')).props.onPress());
    expect(useNavStore.getState().trail.map((t) => t.path)).toEqual(['/a/b']);
  });

  it('Back cuts the trail by one, to the top level from the first folder', async () => {
    const r = await open('/p', []);
    useNavStore.getState().trailPush(H, '/p/src');
    await flush();
    actSync(() => findHost(r.root, byTestId('files-back')).props.onPress());
    expect(useNavStore.getState().trail.map((t) => t.path)).toEqual(['/p']);
    actSync(() => findHost(r.root, byTestId('files-back')).props.onPress());
    expect(useNavStore.getState().trail).toEqual([]);
    expect(textOf(r)).toContain('home server');
  });

  it('keeps each folder’s scroll, and opens it there again', async () => {
    const r = await open('/p', entries(500));
    actSync(() =>
      findHost(r.root, byTestId('folder-list')).props.onScroll({
        nativeEvent: { contentOffset: { y: 530 } },
      }),
    );
    expect(useNavStore.getState().trail[0]!.top).toBe(530);
    useNavStore.getState().trailPush(H, '/p/src');
    await flush();
    actSync(() => findHost(r.root, byTestId('files-back')).props.onPress());
    await flush();
    expect(findHost(r.root, byTestId('folder-list')).props.initialScrollIndex).toBe(10);
  });

  it('virtualises a folder of ten thousand entries', async () => {
    const r = await open('/big', entries(10_000));
    const list = findHost(r.root, byTestId('folder-list'));
    expect(list.props.getItemLayout).toBeTypeOf('function');
    expect(list.props.initialNumToRender).toBeLessThan(50);
  });

  it('says why a folder could not be read, and reads it again on tap', async () => {
    vi.spyOn(api, 'hostFilesList').mockRejectedValue(new Error('permission denied'));
    useNavStore.getState().trailPush(H, '/root');
    const r = renderRN(<FilesTab />);
    await flush();
    expect(textOf(r)).toContain('permission denied');
    actSync(() => findHost(r.root, byTestId('not-loaded-retry')).props.onPress());
    expect(api.hostFilesList).toHaveBeenCalledTimes(2);
  });

  it('waits for the link, not failing, and fills in by itself when it is back', async () => {
    usePresenceStore.getState().setConnection('offline');
    const list = vi.spyOn(api, 'hostFilesList').mockRejectedValue(new Error('Failed to fetch'));
    useNavStore.getState().trailPush(H, '/root');
    const r = renderRN(<FilesTab />);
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
    useNavStore.getState().trailPush(H, '/root');
    const r = renderRN(<FilesTab />);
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
    actSync(() => findHost(r.root, byTestId('favourite-/p/a.md')).props.onPress());
    expect(openFiles(FILES_SUBJECT)).toEqual([{ kind: 'file', hostId: H, path: '/p/a.md' }]);
    actSync(() => useTabsStore.getState().activate(FILES_SUBJECT, 'first'));
    actSync(() => findHost(r.root, byTestId('favourite-/p/src')).props.onPress());
    expect(useNavStore.getState().trail.map((t) => t.path)).toEqual(['/p/src']);
  });

  it('lists the host’s projects apart from the other places to start from', async () => {
    vi.spyOn(api, 'hostFilePlaces').mockResolvedValue({
      home: '/home/tom',
      places: [
        { kind: 'skills', label: 'Skills', path: '/home/tom/.claude/skills' },
        { kind: 'project', label: 'bus-watch', path: '/home/tom/bus-watch' },
        { kind: 'root', label: 'Whole disk', path: '/' },
      ],
    });
    const r = renderRN(<FilesTab />);
    await flush();
    const text = textOf(r);
    expect(text.indexOf('Projects')).toBeLessThan(text.indexOf('bus-watch'));
    expect(text.indexOf('bus-watch')).toBeLessThan(text.indexOf('Other places'));
    expect(text.indexOf('Other places')).toBeLessThan(text.indexOf('Whole disk'));
  });

  it('opens where it was after a restart, with the folders above it in place', async () => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({ path: '/p/src', parent: '/p', entries: [] });
    useNavStore.getState().trailPush(H, '/p');
    useNavStore.getState().trailPush(H, '/p/src');
    const r = renderRN(<FilesTab />);
    await flush();
    expect(findHost(r.root, byTestId('files-title')).props.children).toBe('src');
    actSync(() => findHost(r.root, byTestId('files-back')).props.onPress());
    expect(useNavStore.getState().trail.map((t) => t.path)).toEqual(['/p']);
  });

  it('the search box opens Open a file for the Files tab', async () => {
    const r = renderRN(<FilesTab />);
    await flush();
    actSync(() => findHost(r.root, byTestId('files-search')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/open-file',
      params: { kind: 'files', hostId: H, typing: '1' },
    });
  });

  it('says so when no host is online', async () => {
    resetHosts();
    const r = renderRN(<FilesTab />);
    await flush();
    expect(textOf(r)).toContain('No host online');
  });
});

describe('a new file', () => {
  const press = (r: ReturnType<typeof renderRN>, id: string) =>
    actSync(() => findHost(r.root, byTestId(id)).props.onPress());
  const type = (r: ReturnType<typeof renderRN>, name: string) =>
    actSync(() => findHost(r.root, byTestId('new-file-input')).props.onChangeText(name));
  const blocked = (r: ReturnType<typeof renderRN>) =>
    findHost(r.root, byTestId('new-file-submit')).props.disabled;

  it('from the top of Files goes in the home folder and opens as a tab', async () => {
    const create = vi.spyOn(api, 'hostFileCreate').mockResolvedValue({ path: '' });
    const r = renderRN(<FilesTab />);
    await flush();
    press(r, 'files-new');
    expect(blocked(r)).toBe(true);
    type(r, 'ideas.md');
    press(r, 'new-file-submit');
    await flush();
    expect(create).toHaveBeenCalledWith(H, '/home/tom/ideas.md');
    expect(openFiles(FILES_SUBJECT)).toEqual([
      { kind: 'file', hostId: H, path: '/home/tom/ideas.md' },
    ]);
  });

  it('from a folder’s ⋯ starts in that folder', async () => {
    const create = vi.spyOn(api, 'hostFileCreate').mockResolvedValue({ path: '' });
    const made = vi.fn();
    const r = renderRN(<FolderMenu hostId={H} path="/p" onCreated={made} />);
    press(r, 'folder-menu');
    press(r, 'folder-menu-file');
    type(r, 'a.md');
    press(r, 'new-file-submit');
    await flush();
    expect(create).toHaveBeenCalledWith(H, '/p/a.md');
    expect(made).toHaveBeenCalledWith(H, '/p/a.md', 'file');
  });

  it('goes in another folder when one is picked', async () => {
    const create = vi.spyOn(api, 'hostFileCreate').mockResolvedValue({ path: '' });
    vi.spyOn(api, 'browseFolders').mockResolvedValue({ dir: '/etc', parent: '/', entries: [] });
    const r = renderRN(<FolderMenu hostId={H} path="/p" onCreated={() => {}} />);
    press(r, 'folder-menu');
    press(r, 'folder-menu-file');
    type(r, 'a.md');
    press(r, 'new-file-folder');
    actSync(() => findHost(r.root, byTestId('folder-sheet-search')).props.onChangeText('/etc'));
    press(r, 'folder-sheet-use-typed');
    press(r, 'new-file-submit');
    await flush();
    expect(create).toHaveBeenCalledWith(H, '/etc/a.md');
  });

  it('says why it could not be made and stays open, until the name changes', async () => {
    vi.spyOn(api, 'hostFileCreate').mockRejectedValue(
      new ApiError(409, 'exists: already exists: /p/a.md', { error: 'exists' }),
    );
    const r = renderRN(<FolderMenu hostId={H} path="/p" onCreated={() => {}} />);
    press(r, 'folder-menu');
    press(r, 'folder-menu-file');
    type(r, 'a.md');
    press(r, 'new-file-submit');
    await flush();
    expect(textOf(r)).toContain('a.md already exists');
    type(r, 'b.md');
    expect(textOf(r)).not.toContain('already exists');
  });

  it('is not offered with no host online', async () => {
    resetHosts();
    const r = renderRN(<FilesTab />);
    await flush();
    expect(queryHost(r.root, byTestId('files-new'))).toBeNull();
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

  it('finds in the file from the ⋯ menu, and offers no Find for a picture', () => {
    const onFind = vi.fn();
    const r = renderRN(
      <FileMenu
        hostId={H}
        path="/p/a.md"
        onFind={onFind}
        onRenamed={() => {}}
        onDeleted={() => {}}
      />,
    );
    tap(r, 'file-menu');
    tap(r, 'file-menu-find');
    expect(onFind).toHaveBeenCalledTimes(1);
    const picture = menu('/p/pic.png');
    tap(picture, 'file-menu');
    expect(queryHost(picture.root, byTestId('file-menu-find'))).toBeNull();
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

describe('a file in the Files tab', () => {
  const open = async (path: string) => {
    vi.spyOn(api, 'hostFileRead').mockResolvedValue({
      path,
      content: 'hello',
      size: 5,
      version: 'v1',
    });
    vi.spyOn(api, 'hostFileHead').mockResolvedValue({ path, hasBaseline: true, content: 'hell' });
    useTabsStore.getState().open(FILES_SUBJECT, { kind: 'file', hostId: H, path, line: 3 });
    const r = renderRN(<FilesTab />);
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

  it('remembers the file for Recent, and takes the link’s jump once', async () => {
    await open('/p/a.md');
    expect(useNavStore.getState().recents[H]).toEqual(['/p/a.md']);
    expect(openFiles(FILES_SUBJECT)[0]!.line).toBeUndefined();
  });

  it('Back shows the first tab and keeps the file as a tab; closing it removes it', async () => {
    const r = await open('/p/a.md');
    actSync(() => findHost(r.root, byTestId('files-back')).props.onPress());
    expect(useTabsStore.getState().workspaces[0]!.activeId).toBe('first');
    expect(openFiles(FILES_SUBJECT)).toHaveLength(1);
    expect(routerMock.back).not.toHaveBeenCalled();
    const tab = useTabsStore.getState().workspaces[0]!.tabs[1]!.id;
    actSync(() => useTabsStore.getState().activate(FILES_SUBJECT, tab));
    actSync(() => findHost(r.root, byTestId('tab-close')).props.onPress());
    await flush();
    expect(openFiles(FILES_SUBJECT)).toEqual([]);
  });

  const press = (r: ReturnType<typeof renderRN>, id: string): void =>
    actSync(() => findHost(r.root, byTestId(id)).props.onPress());
  it.each([
    ['its close control', (r: ReturnType<typeof renderRN>) => press(r, 'tab-close')],
    [
      'the menu of its held tab',
      (r: ReturnType<typeof renderRN>) => {
        const tab = useTabsStore.getState().workspaces[0]!.activeId;
        actSync(() => findHost(r.root, byTestId(`tab-${tab}`)).props.onLongPress());
        press(r, 'tab-menu-close');
      },
    ],
  ])('closing by %s asks the page for its last text first, and saves it', async (_, close) => {
    const write = vi
      .spyOn(api, 'hostFileWrite')
      .mockResolvedValue({ path: '/p/a.md', size: 6, version: 'v2' });
    const r = await open('/p/a.md');
    const page = findHost(r.root, byTestId('file-editor')).props;
    const send = (m: object) =>
      actSync(() => page.onMessage({ nativeEvent: { data: JSON.stringify(m) } }));
    send({ type: 'ready' });
    send({ type: 'dirty' });
    close(r);
    expect(openFiles(FILES_SUBJECT)).toHaveLength(1);
    send({ type: 'text', id: 1, text: 'typed just now' });
    await flush();
    expect(openFiles(FILES_SUBJECT)).toEqual([]);
    expect(write).toHaveBeenCalledWith(H, expect.objectContaining({ content: 'typed just now' }));
  });

  it('opens a file again at the line and scroll it was left at', async () => {
    const first = await open('/p/a.md');
    const page = findHost(first.root, byTestId('file-editor')).props;
    const send = (m: object) =>
      actSync(() => page.onMessage({ nativeEvent: { data: JSON.stringify(m) } }));
    send({ type: 'ready' });
    send({ type: 'cursor', line: 40, col: 2 });
    send({ type: 'scroll', top: 812 });
    actSync(() => first.unmount());
    __resetWebView();
    const again = renderRN(<FilesTab />);
    await flush();
    actSync(() =>
      findHost(again.root, byTestId('file-editor')).props.onMessage({
        nativeEvent: { data: '{"type":"ready"}' },
      }),
    );
    expect(__injected.join('\n')).toContain('"line":40,"top":812');
  });

  it('saves the file when its tab is left', async () => {
    const write = vi
      .spyOn(api, 'hostFileWrite')
      .mockResolvedValue({ path: '/p/a.md', size: 6, version: 'v2' });
    const r = await open('/p/a.md');
    const page = findHost(r.root, byTestId('file-editor')).props;
    const send = (m: object) =>
      actSync(() => page.onMessage({ nativeEvent: { data: JSON.stringify(m) } }));
    send({ type: 'ready' });
    send({ type: 'dirty' });
    send({ type: 'text', id: 0, text: 'hello!' });
    actSync(() => findHost(r.root, byTestId('files-back')).props.onPress());
    await flush();
    expect(write).toHaveBeenCalledWith(H, expect.objectContaining({ content: 'hello!' }));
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

  it('says nothing of saving a file that never loaded', async () => {
    vi.spyOn(api, 'hostFileHead').mockResolvedValue({ path: '/p/gone.md', hasBaseline: false });
    vi.spyOn(api, 'hostFileRead').mockRejectedValue(new Error('not there'));
    useTabsStore.getState().open(FILES_SUBJECT, { kind: 'file', hostId: H, path: '/p/gone.md' });
    const r = renderRN(<FilesTab />);
    await flush();
    expect(textOf(r)).toContain('not there');
    expect(queryHost(r.root, byTestId('file-status'))).toBeNull();
  });

  it('shows an image as an image, with no editor', async () => {
    const raw = vi.spyOn(api, 'hostFileRaw').mockResolvedValue(new Blob(['hi!']));
    const r = await open('/p/pic.png');
    await actAsync(flush);
    expect(queryHost(r.root, byTestId('file-editor'))).toBeNull();
    // The server gives no link to a host's file, so an address alone would be refused.
    expect(raw).toHaveBeenCalledWith(H, '/p/pic.png');
    const image = findHost(r.root, (i) => i.type === 'Image');
    expect(image.props['source']).toEqual({ uri: 'data:image/*;base64,aGkh' });
  });

  it('draws an SVG, and says why an image cannot be read', async () => {
    const raw = vi.spyOn(api, 'hostFileRaw').mockResolvedValue(new Blob(['<svg/>']));
    const drawn = await open('/p/plan.svg');
    await actAsync(flush);
    expect(findHost(drawn.root, byTestId('served-svg')).props['source'].html).toContain(
      `data:image/svg+xml;base64,${btoa('<svg/>')}`,
    );
    actSync(() => drawn.unmount());
    raw.mockRejectedValue(new Error('too big'));
    const failed = await open('/p/big.png');
    await actAsync(flush);
    expect(textOf(failed)).toContain('too big');
  });
});

function textOf(r: ReturnType<typeof renderRN>): string {
  return JSON.stringify(r.toJSON());
}
