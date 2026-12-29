import { HOST_SEARCH_FIELDS_PROTOCOL, type WireEvent } from '@patch/wire';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  noAnswer,
  registerFileEvents,
  useChangesStore,
  useDirStore,
  useFilesStore,
  usePresenceStore,
  useSearchStore,
} from '../../src/index.js';
import { harness } from '../connection/support.js';
import { wire } from '../memory.js';

const search = () => useSearchStore.getState();
const read = vi.spyOn(api, 'hostFileRead');
const list = vi.spyOn(api, 'hostFilesList');

const request = { hostId: 'h1', root: '/r', kind: 'content', query: 'needle' } as const;

beforeEach(() => {
  vi.clearAllMocks();
  wire.reset();
  search()._reset();
  useFilesStore.getState()._reset();
  useDirStore.getState()._reset();
  useChangesStore.getState()._reset();
});

describe('search', () => {
  it('sends the request, gathers hits as they come and ends on done', () => {
    search().start(request);
    const sent = wire.sent[0] as { type: string; searchId: string };
    expect(sent).toMatchObject({ type: 'patch.host_search.request', ...request });
    const searchId = sent.searchId;
    const hit = (line: number) => ({ path: 'a.ts', line, column: 1, preview: 'needle' });
    search().ingest({ type: 'patch.host_search.result', searchId, matches: [hit(1)] });
    search().ingest({ type: 'patch.host_search.result', searchId, matches: [hit(2)] });
    expect(search().content.matches.map((m) => m.line)).toEqual([1, 2]);
    search().ingest({ type: 'patch.host_search.done', searchId, ok: true, truncated: true });
    expect(search().content).toMatchObject({ done: true, truncated: true, error: null });
  });

  it('a name search replaces its list with each answer', () => {
    search().start({ ...request, kind: 'names', indexId: 'ix' });
    const searchId = (wire.sent[0] as { searchId: string }).searchId;
    search().ingest({ type: 'patch.host_search.result', searchId, files: ['a', 'b'] });
    search().ingest({ type: 'patch.host_search.result', searchId, files: ['b'] });
    expect(search().names.files).toEqual(['b']);
  });

  it('sends folders and first to a server that takes them, and keeps the folders it hears', () => {
    usePresenceStore.getState().setServerProtocol(HOST_SEARCH_FIELDS_PROTOCOL);
    search().start({
      ...request,
      kind: 'names',
      indexId: 'ix',
      folders: true,
      first: '/r/p',
      outsideProjects: true,
    });
    const sent = wire.sent[0] as { searchId: string };
    expect(sent).toMatchObject({ folders: true, first: '/r/p', outsideProjects: true });
    search().ingest({
      type: 'patch.host_search.result',
      searchId: sent.searchId,
      files: ['p/a'],
      folders: ['p'],
    });
    expect(search().names).toMatchObject({ files: ['p/a'], folders: ['p'] });
  });

  it('leaves them out for a server that would refuse them, and for one not yet heard from', () => {
    for (const protocol of [HOST_SEARCH_FIELDS_PROTOCOL - 1, null]) {
      wire.reset();
      usePresenceStore.setState({ serverProtocol: protocol });
      search().start({
        ...request,
        kind: 'names',
        folders: true,
        first: '/r/p',
        outsideProjects: true,
      });
      expect(wire.sent[0]).not.toHaveProperty('folders');
      expect(wire.sent[0]).not.toHaveProperty('outsideProjects');
      expect(wire.sent[0]).not.toHaveProperty('first');
    }
  });

  it('a name search and a content search run side by side', () => {
    search().start(request);
    search().start({ ...request, kind: 'names', indexId: 'ix' });
    expect(wire.sent).toHaveLength(2);
    const [content, names] = wire.sent.map((m) => (m as { searchId: string }).searchId);
    search().ingest({ type: 'patch.host_search.result', searchId: names!, files: ['a'] });
    search().ingest({
      type: 'patch.host_search.result',
      searchId: content!,
      matches: [{ path: 'a', line: 1, column: 1, preview: '' }],
    });
    expect(search().names.files).toEqual(['a']);
    expect(search().content.matches).toHaveLength(1);
  });

  it('starting another of the same kind cancels the running one and forgets its answers', () => {
    search().start(request);
    const first = (wire.sent[0] as { searchId: string }).searchId;
    search().start({ ...request, query: 'other' });
    expect(wire.sent[1]).toEqual({ type: 'patch.host_search.cancel', searchId: first });
    search().ingest({
      type: 'patch.host_search.result',
      searchId: first,
      matches: [{ path: 'old.ts', line: 1, column: 1, preview: '' }],
    });
    expect(search().content.matches).toEqual([]);
  });

  it('does not cancel a search that is finished, and says why one failed', () => {
    search().start(request);
    const searchId = (wire.sent[0] as { searchId: string }).searchId;
    search().ingest({
      type: 'patch.host_search.done',
      searchId,
      ok: false,
      error: { code: 'not_found', message: 'nothing at /r' },
    });
    expect(search().content.error).toBe('nothing at /r');
    search().cancel();
    expect(wire.sent).toHaveLength(1);
  });

  it('closing a name session tells the host', () => {
    search().closeNames('h1', 'ix');
    expect(wire.sent[0]).toEqual({ type: 'patch.host_search.close', hostId: 'h1', indexId: 'ix' });
  });
});

describe('file events', () => {
  async function connected() {
    const h = harness();
    registerFileEvents(h.conn);
    const socket = h.greeted();
    read.mockResolvedValueOnce({ path: '/p/a', content: 'one', size: 3, version: 'v1' });
    await useFilesStore.getState().open('h1', '/p/a');
    list.mockResolvedValue({ path: '/p', parent: '/', entries: [] });
    await useDirStore.getState().list('h1', '/p');
    read.mockClear();
    list.mockClear();
    return socket;
  }

  it('a change reads the open file and its folder again', async () => {
    const socket = await connected();
    read.mockResolvedValueOnce({ path: '/p/a', content: 'two', size: 3, version: 'v2' });
    socket.receive({ type: 'patch.host_file_changed', hostId: 'h1', path: '/p/a', at: 1 });
    await vi.waitFor(() => expect(useFilesStore.getState().files['h1\n/p/a']!.content).toBe('two'));
    expect(list).toHaveBeenCalledWith('h1', '/p');
  });

  it('a save this surface made, announced with its own version, reads nothing', async () => {
    const socket = await connected();
    socket.receive({
      type: 'patch.host_file_changed',
      hostId: 'h1',
      path: '/p/a',
      version: 'v1',
      at: 1,
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('an agent editing marks the file, and finishing reads it again and lists the change', async () => {
    const socket = await connected();
    socket.receive({
      type: 'patch.host_file_activity',
      hostId: 'h1',
      path: '/p/a',
      chatId: 'c1',
      state: 'editing',
      at: 1,
    });
    expect(useFilesStore.getState().files['h1\n/p/a']!.agentEditing).toBe(true);
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({ path: '/p/a', content: 'agent', size: 5, version: 'v7' });
    socket.receive({
      type: 'patch.host_file_activity',
      hostId: 'h1',
      path: '/p/a',
      chatId: 'c1',
      state: 'done',
      at: 2,
    });
    await vi.waitFor(() =>
      expect(useFilesStore.getState().files['h1\n/p/a']).toMatchObject({
        content: 'agent',
        agentEditing: false,
      }),
    );
    expect(useChangesStore.getState().byHost.h1).toEqual([
      { path: '/p/a', chatId: 'c1', state: 'done', at: 2 },
    ]);
  });

  it('search results arrive through the connection', async () => {
    const socket = await connected();
    search().start(request);
    const searchId = (wire.sent[0] as { searchId: string }).searchId;
    socket.receive({
      type: 'patch.host_search.result',
      searchId,
      matches: [{ path: 'a.ts', line: 3, column: 2, preview: 'x' }],
    });
    socket.receive({ type: 'patch.host_search.done', searchId, ok: true });
    expect(search().content).toMatchObject({ done: true });
    expect(search().content.matches).toHaveLength(1);
  });

  it('after the link returns, held files and folders are read again', async () => {
    const socket = await connected();
    read.mockResolvedValueOnce({ path: '/p/a', content: 'missed', size: 6, version: 'v3' });
    socket.receive({
      type: 'auth.ok',
      accountId: 'a',
      surfaceId: 's',
      hosts: [],
      protocol: 100,
      serverVersion: '1',
    });
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    expect(list).toHaveBeenCalled();
  });

  it('after the link returns, a file and a folder whose read was refused while it was down are read again', async () => {
    const h = harness();
    registerFileEvents(h.conn);
    const socket = h.greeted();
    read.mockRejectedValueOnce(noAnswer(new TypeError('no link')));
    list.mockRejectedValueOnce(noAnswer(new TypeError('no link')));
    await useFilesStore.getState().open('h1', '/p/a');
    await useDirStore.getState().list('h1', '/p');
    expect(useFilesStore.getState().files['h1\n/p/a']!.error).not.toBeNull();
    expect(useDirStore.getState().lists['h1\n/p']).toMatchObject({ loaded: false });
    expect(useDirStore.getState().lists['h1\n/p']!.error).not.toBeNull();
    read.mockResolvedValueOnce({ path: '/p/a', content: 'back', size: 4, version: 'v1' });
    list.mockResolvedValueOnce({ path: '/p', parent: '/', entries: [] });
    socket.receive({
      type: 'auth.ok',
      accountId: 'a',
      surfaceId: 's',
      hosts: [],
      protocol: 100,
      serverVersion: '1',
    });
    await vi.waitFor(() =>
      expect(useDirStore.getState().lists['h1\n/p']).toMatchObject({ loaded: true, error: null }),
    );
    await vi.waitFor(() =>
      expect(useFilesStore.getState().files['h1\n/p/a']).toMatchObject({ error: null }),
    );
  });

  it('a host that comes back is asked once again for what has nothing to show, and for nothing else', async () => {
    const h = harness();
    registerFileEvents(h.conn);
    h.greeted();
    usePresenceStore.getState().setHostOnline('h1', false);
    read.mockRejectedValueOnce(new Error('host away'));
    list.mockRejectedValueOnce(new Error('host away'));
    await useFilesStore.getState().open('h1', '/p/a');
    await useDirStore.getState().list('h1', '/p');
    list.mockResolvedValueOnce({ path: '/q', parent: '/', entries: [] });
    await useDirStore.getState().list('h1', '/q');
    read.mockClear();
    list.mockClear();
    read.mockResolvedValue({ path: '/p/a', content: 'back', size: 4, version: 'v1' });
    list.mockResolvedValue({ path: '/p', parent: '/', entries: [] });
    usePresenceStore.getState().setHostOnline('h1', true);
    usePresenceStore.getState().setHostOnline('h1', true);
    await vi.waitFor(() =>
      expect(useDirStore.getState().lists['h1\n/p']).toMatchObject({ loaded: true }),
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith('h1', '/p');
    await vi.waitFor(() =>
      expect(useFilesStore.getState().files['h1\n/p/a']!.content).toBe('back'),
    );
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('open files', () => {
  const said = (socket: { sent: unknown[] }) =>
    socket.sent
      .map((e) => (typeof e === 'string' ? JSON.parse(e) : e) as WireEvent)
      .filter((e) => e.type === 'patch.host_files.open')
      .map((e) => e.paths);
  const auth = {
    type: 'auth.ok',
    accountId: 'a',
    surfaceId: 's',
    hosts: [],
    protocol: 100,
    serverVersion: '1',
  } as const;

  function connected() {
    const h = harness();
    registerFileEvents(h.conn);
    return h.greeted();
  }

  beforeEach(() => {
    read.mockResolvedValue({ path: '/p/a', content: 'one', size: 3, version: 'v1' });
  });

  it('says the whole list as the first editor on a file mounts and its last one goes', async () => {
    const socket = connected();
    const files = useFilesStore.getState();
    await files.open('h1', '/p/a', { mounted: true });
    await files.open('h1', '/p/a', { mounted: true });
    await files.open('h1', '/p/b', { mounted: true });
    await files.open('h1', '/p/only-read');
    expect(said(socket)).toEqual([['/p/a'], ['/p/a', '/p/b']]);
    await files.release('h1', '/p/a');
    expect(said(socket)).toHaveLength(2);
    await files.release('h1', '/p/a');
    expect(said(socket).at(-1)).toEqual(['/p/b']);
    files.forget('h1', '/p/b');
    expect(said(socket).at(-1)).toEqual([]);
  });

  it('says it again after the link returns', async () => {
    const socket = connected();
    await useFilesStore.getState().open('h1', '/p/a', { mounted: true });
    socket.receive(auth);
    expect(said(socket)).toEqual([['/p/a'], ['/p/a']]);
  });
});
