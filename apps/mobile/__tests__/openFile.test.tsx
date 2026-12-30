// Open a file (spec/15 § Files): what it offers before anything is typed, what typing finds, and that a
// choice becomes a tab of the workspace it was opened from.

import {
  api,
  configureDelivery,
  useChatStore,
  useNavStore,
  usePlacesStore,
  usePresenceStore,
  useSearchStore,
} from '@patch/client';
import { HOST_SEARCH_FIELDS_PROTOCOL, type HostFilesEntry } from '@patch/wire';
import React from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { OpenFile } from '../src/components/files/OpenFile';
import { FILES_SUBJECT, openFiles, resetTabs } from './testUtils/tabs';
import {
  actSync,
  byTestId,
  findAllHost,
  findHost,
  flush,
  queryHost,
  renderRN,
} from './testUtils/render';
import { __pressBack } from './stubs/react-native';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';

const H = 'h1';
const CHAT = { kind: 'chat', chatId: 'c1' } as const;
const sent: Array<Record<string, unknown>> = [];
const text = (r: ReturnType<typeof renderRN>): string => JSON.stringify(r.toJSON());

beforeEach(() => {
  sent.length = 0;
  configureDelivery({ send: (e: never) => void sent.push(e), outbox: {} } as never);
  usePresenceStore.setState({ serverProtocol: HOST_SEARCH_FIELDS_PROTOCOL });
  resetHosts();
  resetTabs();
  usePlacesStore.getState()._reset();
  useSearchStore.getState()._reset();
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Fix the bus',
      hostId: H,
      folder: '/home/tom/bus-watch',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ] as never);
  reportHost(H, { hostName: 'home server' });
  vi.spyOn(api, 'hostFilePlaces').mockResolvedValue({
    home: '/home/tom',
    places: [
      { kind: 'skills', label: 'Skills', path: '/home/tom/.claude/skills' },
      { kind: 'project', label: 'bus-watch', path: '/home/tom/bus-watch' },
      { kind: 'root', label: 'Whole disk', path: '/' },
    ],
  });
  vi.spyOn(api, 'hostFileRecent').mockResolvedValue({
    changes: [
      { path: '/home/tom/bus-watch/stops.ts', chatId: 'c1', state: 'editing', at: Date.now() },
      { path: '/home/tom/other/x.ts', chatId: 'c2', state: 'done', at: Date.now() },
    ],
  });
});
afterEach(() => vi.restoreAllMocks());

async function render(over: { onClose?: () => void; browse?: string; typing?: boolean } = {}) {
  const onClose = over.onClose ?? vi.fn();
  const r = renderRN(
    <OpenFile
      subject={CHAT}
      hostId={undefined}
      browse={over.browse}
      typing={over.typing ?? false}
      onClose={onClose}
    />,
  );
  await flush();
  return { r, onClose };
}

const changedRows = (r: ReturnType<typeof renderRN>) =>
  findAllHost(r.root, (n) => String(n.props.testID ?? '').startsWith('changed-'));

describe('before anything is typed', () => {
  it('lists what was edited in this chat only, recent files, and where to browse', async () => {
    useNavStore.getState().noteOpened(H, '/home/tom/.claude/skills/buy/SKILL.md');
    const { r } = await render();
    const t = text(r);
    expect(t).toContain('Edited in this chat');
    expect(t).toContain('stops.ts');
    expect(t).not.toContain('x.ts');
    expect(t).toContain('SKILL.md');
    for (const place of ['bus-watch', 'Skills', 'Whole disk']) expect(t).toContain(place);
    expect(changedRows(r)).toHaveLength(1);
  });

  it('opens a choice as a tab of the chat and closes', async () => {
    const { r, onClose } = await render();
    actSync(() => changedRows(r)[0]!.props.onPress());
    expect(openFiles(CHAT)).toEqual([
      { kind: 'file', hostId: H, path: '/home/tom/bus-watch/stops.ts' },
    ]);
    expect(openFiles(FILES_SUBJECT)).toEqual([]);
    expect(onClose).toHaveBeenCalled();
  });

  it('browses the chat’s project in place, and a file there opens as a tab', async () => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({
      path: '/home/tom/bus-watch',
      parent: null,
      entries: [{ name: 'a.md', type: 'file', size: 1 } as HostFilesEntry],
    });
    const { r, onClose } = await render();
    const browse = findHost(r.root, (n) => n.props.accessibilityLabel === 'bus-watch');
    actSync(() => browse.props.onPress());
    await flush();
    actSync(() => findHost(r.root, byTestId('entry-a.md')).props.onPress());
    expect(openFiles(CHAT).map((f) => f.path)).toEqual(['/home/tom/bus-watch/a.md']);
    expect(onClose).toHaveBeenCalled();
  });

  it('starts in the folder it was asked to browse', async () => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({ path: '/p', parent: null, entries: [] });
    const { r } = await render({ browse: '/p' });
    expect(findHost(r.root, byTestId('files-title')).props.children).toBe('p');
  });

  it('Back goes up one folder at a time, and from the first is the screen’s own', async () => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({
      path: '/p',
      parent: null,
      entries: [{ name: 'src', type: 'dir' } as HostFilesEntry],
    });
    const { r } = await render({ browse: '/p' });
    const title = () => findHost(r.root, byTestId('files-title')).props.children;
    actSync(() => findHost(r.root, byTestId('entry-src')).props.onPress());
    await flush();
    expect(title()).toBe('src');
    actSync(() => expect(__pressBack()).toBe(true));
    expect(title()).toBe('p');
    actSync(() => expect(__pressBack()).toBe(false));
  });

  it('is ready to type only when opened from a search box', async () => {
    const box = async (typing: boolean) =>
      findHost((await render({ typing })).r.root, byTestId('open-file-search')).props.autoFocus;
    expect(await box(true)).toBe(true);
    expect(await box(false)).toBe(false);
  });
});

describe('typing', () => {
  const typeQuery = async (r: ReturnType<typeof renderRN>, q: string) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      actSync(() => findHost(r.root, byTestId('open-file-search')).props.onChangeText(q));
      await vi.advanceTimersByTimeAsync(300);
    } finally {
      vi.useRealTimers();
    }
  };

  it('asks the host for folders too, with the chat’s project first', async () => {
    const { r } = await render();
    await typeQuery(r, 'stops');
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: 'patch.host_search.request',
        kind: 'names',
        root: '/home/tom',
        query: 'stops',
        folders: true,
        first: '/home/tom/bus-watch',
      }),
    );
  });

  it('shows the project’s matches, then other projects’, then lines, and each opens as what it is', async () => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({ path: '/', parent: null, entries: [] });
    const { r, onClose } = await render();
    await typeQuery(r, 'stops');
    const ask = (kind: 'names' | 'content') =>
      sent.find((e) => e.type === 'patch.host_search.request' && e.kind === kind)!['searchId'];
    actSync(() => {
      useSearchStore.getState().ingest({
        type: 'patch.host_search.result',
        searchId: ask('names'),
        files: ['bus-watch/src/stops.ts', '/srv/maps/stops.json'],
        folders: ['bus-watch/stops'],
      } as never);
      useSearchStore.getState().ingest({
        type: 'patch.host_search.result',
        searchId: ask('content'),
        matches: [{ path: 'bus-watch/src/stops.ts', line: 7, preview: 'const stops' }],
      } as never);
    });
    const t = text(r);
    expect(queryHost(r.root, byTestId('search-running'))).not.toBeNull();
    expect(t.indexOf('In bus-watch')).toBeLessThan(t.indexOf('Other projects'));
    expect(t.indexOf('Other projects')).toBeLessThan(t.indexOf('Inside files'));
    actSync(() => findHost(r.root, byTestId('search-hit')).props.onPress());
    expect(openFiles(CHAT)).toEqual([
      { kind: 'file', hostId: H, path: '/home/tom/bus-watch/src/stops.ts', line: 7 },
    ]);
    expect(onClose).toHaveBeenCalled();
    actSync(() =>
      findHost(r.root, (n) => n.props.accessibilityLabel === 'stops.json').props.onPress(),
    );
    expect(openFiles(CHAT).at(-1)!.path).toBe('/srv/maps/stops.json');
  });

  it('shows it is looking until both searches are done, then that nothing was found', async () => {
    const { r } = await render();
    await typeQuery(r, 'zzz');
    const running = () => queryHost(r.root, byTestId('search-running'));
    expect(running()).not.toBeNull();
    expect(text(r)).not.toContain('Nothing found');
    actSync(() => {
      for (const e of sent.filter((s) => s.type === 'patch.host_search.request'))
        useSearchStore
          .getState()
          .ingest({ type: 'patch.host_search.done', searchId: e['searchId'], ok: true } as never);
    });
    expect(running()).toBeNull();
    expect(text(r)).toContain('Nothing found');
  });

  it('says some of it was not searched only once both searches are done', async () => {
    const { r } = await render();
    await typeQuery(r, 'zzz');
    const finish = (kind: string) =>
      actSync(() =>
        useSearchStore.getState().ingest({
          type: 'patch.host_search.done',
          searchId: sent.find((e) => e['kind'] === kind)!['searchId'],
          ok: true,
          truncated: true,
        } as never),
      );
    finish('names');
    expect(text(r)).not.toContain('not everything could be searched');
    finish('content');
    expect(text(r)).toContain('Nothing found, but not everything could be searched');
  });

  it('says why a typed path cannot be opened, until it is changed', async () => {
    vi.spyOn(api, 'hostFilesList').mockRejectedValue(new Error('nothing at /nope'));
    const { r } = await render();
    const type = (q: string) =>
      actSync(() => findHost(r.root, byTestId('open-file-search')).props.onChangeText(q));
    type('/nope');
    actSync(() => findHost(r.root, byTestId('go-typed')).props.onPress());
    await flush();
    expect(text(r)).toContain('nothing at /nope');
    type('/nop');
    expect(text(r)).not.toContain('nothing at /nope');
  });

  it('takes a typed path to the folder or file it is', async () => {
    vi.spyOn(api, 'hostFilesList').mockResolvedValue({ path: '/etc', parent: '/', entries: [] });
    const { r } = await render();
    actSync(() => findHost(r.root, byTestId('open-file-search')).props.onChangeText('/etc'));
    actSync(() => findHost(r.root, byTestId('go-typed')).props.onPress());
    await flush();
    expect(findHost(r.root, byTestId('files-title')).props.children).toBe('etc');
  });

  const row = (r: ReturnType<typeof renderRN>) => queryHost(r.root, byTestId('open-file-new'));

  it('makes a file of the typed name in the chat’s project, once nothing more can be found', async () => {
    const create = vi.spyOn(api, 'hostFileCreate').mockResolvedValue({ path: '' });
    const { r, onClose } = await render();
    expect(row(r)!.props.accessibilityLabel).toBe('New file');
    await typeQuery(r, 'ideas.md');
    expect(row(r)).toBeNull();
    actSync(() => {
      for (const e of sent.filter((s) => s.type === 'patch.host_search.request'))
        useSearchStore
          .getState()
          .ingest({ type: 'patch.host_search.done', searchId: e['searchId'], ok: true } as never);
    });
    actSync(() => row(r)!.props.onPress());
    expect(findHost(r.root, byTestId('new-file-input')).props.value).toBe('ideas.md');
    actSync(() => findHost(r.root, byTestId('new-file-submit')).props.onPress());
    await flush();
    expect(create).toHaveBeenCalledWith(H, '/home/tom/bus-watch/ideas.md');
    expect(openFiles(CHAT)).toEqual([
      { kind: 'file', hostId: H, path: '/home/tom/bus-watch/ideas.md' },
    ]);
    expect(onClose).toHaveBeenCalled();
  });

  it('offers to make a typed path', async () => {
    const { r } = await render();
    actSync(() =>
      findHost(r.root, byTestId('open-file-search')).props.onChangeText('~/notes/ideas.md'),
    );
    expect(row(r)!.props.accessibilityLabel).toBe('New file ideas.md');
    expect(text(r)).toContain('~/notes');
  });
});
