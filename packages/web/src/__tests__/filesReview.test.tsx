import { act, render, screen } from '@testing-library/react';
import { api, fileKey, useFilesStore, type FileState } from '@patch/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeTypedPath, pathErrorText } from '../files/typedPath.js';
import { flushFilesOnLeave } from '../files/flushOnLeave.js';
import { FileStatus } from '../files/FileStatus.js';
import { remove, rename } from '../files/explorer/rowActions.js';
import { useUiStore } from '../stores/uiStore.js';

const created: { doc: string; destroy: ReturnType<typeof vi.fn> }[] = [];
vi.mock('@patch/editor', () => ({
  languageOf: () => ({ label: 'Text' }),
  createEditor: (_host: HTMLElement, o: { doc: string }) => {
    const e = {
      doc: o.doc,
      destroy: vi.fn(),
      setDoc: vi.fn(),
      setBaseline: vi.fn(),
      goToLine: vi.fn(),
      focus: vi.fn(),
      getText: () => o.doc,
    };
    created.push(e);
    return e;
  },
}));
const { FileEditor } = await import('../files/FileEditor.js');

const H = 'h1';
const P = '/p/a.md';
const store = () => useFilesStore.getState();

describe('normalizeTypedPath', () => {
  it.each([
    ['/a/b/', '/a/b'],
    ['/a/./b/../c', '/a/c'],
    ['/../..', '/'],
    ['/', '/'],
    ['~', '/home/me'],
    ['~/x/', '/home/me/x'],
    ['  /a//b  ', '/a/b'],
  ])('%s is %s', (typed, want) => expect(normalizeTypedPath(typed, '/home/me/')).toBe(want));

  it.each(['abc', '~other/x', '', './x'])('%j names no host path', (typed) =>
    expect(normalizeTypedPath(typed, '/home/me')).toBeNull(),
  );

  it('gives a host error as its own sentence', () => {
    expect(pathErrorText(new Error('not_found: nothing at /x'))).toBe('not_found: nothing at /x');
    expect(pathErrorText('plain')).toBe('plain');
  });
});

describe('flushFilesOnLeave', () => {
  it('saves everything unsaved when the page is hidden or goes away, and stops when told', () => {
    const flushAll = vi.spyOn(store(), 'flushAll').mockResolvedValue();
    const stop = flushFilesOnLeave();
    window.dispatchEvent(new Event('pagehide'));
    expect(flushAll).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushAll).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushAll).toHaveBeenCalledTimes(2);
    stop();
    window.dispatchEvent(new Event('pagehide'));
    expect(flushAll).toHaveBeenCalledTimes(2);
    flushAll.mockRestore();
  });
});

const held = (over: Partial<FileState> = {}): FileState => ({
  hostId: H,
  path: P,
  content: 'disk',
  version: 'v1',
  dirty: true,
  draft: null,
  loading: false,
  error: null,
  saving: false,
  saveError: null,
  conflict: null,
  agentEditing: false,
  touchedAt: 0,
  ...over,
});

describe('FileStatus', () => {
  beforeEach(() => store()._reset());

  it('offers Keep mine only under a conflict, and it saves the text over the disk', () => {
    const keep = vi.spyOn(store(), 'keepMine').mockResolvedValue();
    const { rerender } = render(
      <FileStatus file={held()} cursor={{ line: 1, col: 1 }} language="Text" />,
    );
    expect(screen.queryByTestId('file-keep-mine')).toBeNull();
    rerender(
      <FileStatus
        file={held({ conflict: { content: 'theirs', version: 'v2' } })}
        cursor={{ line: 1, col: 1 }}
        language="Text"
      />,
    );
    act(() => screen.getByTestId('file-keep-mine').click());
    expect(keep).toHaveBeenCalledWith(H, P);
    keep.mockRestore();
  });
});

describe('FileEditor', () => {
  beforeEach(() => {
    store()._reset();
    created.length = 0;
    vi.spyOn(api, 'hostFileRead').mockResolvedValue({
      path: P,
      content: 'disk',
      size: 4,
      version: 'v1',
    });
    vi.spyOn(api, 'hostFileHead').mockResolvedValue({ path: P, hasBaseline: false });
  });
  afterEach(() => vi.restoreAllMocks());

  it('opens on the draft a closed editor left, not on the disk text', async () => {
    await store().open(H, P);
    useFilesStore.setState((s) => ({
      files: {
        ...s.files,
        [fileKey(H, P)]: { ...s.files[fileKey(H, P)]!, dirty: true, draft: 'mine' },
      },
    }));
    render(<FileEditor hostId={H} path={P} line={undefined} tabId="t1" focused={false} />);
    await act(async () => {});
    expect(created[0]?.doc).toBe('mine');
  });

  it('counts a conflict as unsaved on the tab', async () => {
    await store().open(H, P);
    useFilesStore.setState((s) => ({
      files: {
        ...s.files,
        [fileKey(H, P)]: {
          ...s.files[fileKey(H, P)]!,
          dirty: true,
          conflict: { content: 'theirs', version: 'v2' },
        },
      },
    }));
    const { useLayoutStore } = await import('../stores/layoutStore.js');
    const setDirty = vi.spyOn(useLayoutStore.getState(), 'setDirty');
    render(<FileEditor hostId={H} path={P} line={undefined} tabId="t1" focused={false} />);
    await act(async () => {});
    expect(setDirty).toHaveBeenCalledWith('t1', true);
  });

  it('reads the file again if its entry goes while the editor is mounted', async () => {
    render(<FileEditor hostId={H} path={P} line={undefined} tabId="t1" focused={false} />);
    await act(async () => {});
    expect(store().files[fileKey(H, P)]).toBeDefined();
    const reads = vi.mocked(api.hostFileRead).mock.calls.length;
    await act(async () => store().forget(H, P));
    await act(async () => {});
    expect(vi.mocked(api.hostFileRead).mock.calls.length).toBe(reads + 1);
    expect(store().files[fileKey(H, P)]).toBeDefined();
  });
});

describe('rename and delete from the tree', () => {
  beforeEach(() => store()._reset());
  afterEach(() => vi.restoreAllMocks());

  it('rename takes the unsaved text to the new path; delete drops the entry', async () => {
    vi.spyOn(useUiStore.getState(), 'prompt').mockResolvedValue('b.md');
    vi.spyOn(useUiStore.getState(), 'confirm').mockResolvedValue(true);
    vi.spyOn(api, 'hostFileRename').mockResolvedValue({ path: '/p/b.md' });
    vi.spyOn(api, 'hostFileDelete').mockResolvedValue({ path: '/p/b.md' });
    vi.spyOn(api, 'hostFileRead').mockResolvedValue({
      path: P,
      content: 'disk',
      size: 4,
      version: 'v1',
    });
    const write = vi
      .spyOn(api, 'hostFileWrite')
      .mockResolvedValue({ path: '/p/b.md', size: 6, version: 'v2' });
    await store().open(H, P);
    store().edit(H, P, () => 'edited');
    await rename(H, P);
    expect(write).toHaveBeenCalledWith(H, {
      path: '/p/b.md',
      content: 'edited',
      baseVersion: 'v1',
    });
    expect(store().files[fileKey(H, P)]).toBeUndefined();
    expect(store().files[fileKey(H, '/p/b.md')]).toBeDefined();
    await remove(H, '/p/b.md');
    expect(store().files[fileKey(H, '/p/b.md')]).toBeUndefined();
  });
});
