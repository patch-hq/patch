import { act, render, screen } from '@testing-library/react';
import { api, fileKey, useFilesStore, type FileState } from '@patch/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeTypedPath, pathErrorText } from '../files/typedPath.js';
import { flushFilesOnLeave } from '../files/flushOnLeave.js';
import { FileStatus } from '../files/FileStatus.js';
import { remove, rename } from '../files/explorer/rowActions.js';
import { markUnsavedFiles } from '../files/unsavedMarks.js';
import { tabsOf } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { single } from './layoutFixtures.js';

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
        file={held({
          saveError: 'Changed on disk',
          conflict: { content: 'theirs', version: 'v2' },
        })}
        cursor={{ line: 1, col: 1 }}
        language="Text"
      />,
    );
    expect(screen.getByTestId('file-save-state').textContent).toMatch(/^Changed on disk/);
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
    render(<FileEditor hostId={H} path={P} line={undefined} focused={false} />);
    await act(async () => {});
    expect(created[0]?.doc).toBe('mine');
  });

  it('reads the file again if its entry goes while the editor is mounted', async () => {
    render(<FileEditor hostId={H} path={P} line={undefined} focused={false} />);
    await act(async () => {});
    expect(store().files[fileKey(H, P)]).toBeDefined();
    const reads = vi.mocked(api.hostFileRead).mock.calls.length;
    await act(async () => store().forget(H, P));
    await act(async () => {});
    expect(vi.mocked(api.hostFileRead).mock.calls.length).toBe(reads + 1);
    expect(store().files[fileKey(H, P)]).toBeDefined();
  });
});

describe('the unsaved mark', () => {
  const layout = () => useLayoutStore.getState();
  let stop: () => void;
  beforeEach(async () => {
    store()._reset();
    layout().load(
      single([
        { kind: 'chat', chatId: 'c1' },
        { kind: 'file', hostId: H, path: P },
      ]),
    );
    vi.spyOn(api, 'hostFileRead').mockResolvedValue({
      path: P,
      content: 'disk',
      size: 4,
      version: 'v1',
    });
    await store().open(H, P);
    stop = markUnsavedFiles();
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });
  const set = (over: Partial<FileState>): void =>
    useFilesStore.setState({ files: { [fileKey(H, P)]: held(over) } });
  const marked = () => tabsOf(layout()).find((t) => t.ref.kind === 'file')?.dirty ?? false;

  it('is on the tab while a save has failed or the disk differs, with no editor mounted', () => {
    expect(marked()).toBe(false);
    set({ saveError: 'disk full' });
    expect(marked()).toBe(true);
    set({ conflict: { content: 'theirs', version: 'v2' } });
    expect(marked()).toBe(true);
    set({ dirty: false });
    expect(marked()).toBe(false);
  });

  it('Discard drops the text; declining keeps the tab and the text', async () => {
    set({ saveError: 'disk full', draft: 'mine' });
    const confirm = vi.spyOn(useUiStore.getState(), 'confirm').mockResolvedValue(false);
    await layout().closeTab('w1-t1');
    expect(marked()).toBe(true);
    expect(store().files[fileKey(H, P)]?.draft).toBe('mine');
    confirm.mockResolvedValue(true);
    await layout().closeTab('w1-t1');
    expect(tabsOf(layout())).toHaveLength(1);
    expect(store().files[fileKey(H, P)]).toBeUndefined();
  });

  it('Discard keeps the text while another tab still shows the file', async () => {
    layout().place({ kind: 'file', hostId: H, path: P }, 'group');
    set({ saveError: 'disk full', draft: 'mine' });
    vi.spyOn(useUiStore.getState(), 'confirm').mockResolvedValue(true);
    await layout().closeTab('w1-t1');
    expect(store().files[fileKey(H, P)]?.draft).toBe('mine');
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
    write.mockRejectedValueOnce(new Error('disk full'));
    await rename(H, P);
    // Saved where it is before the rename; what that could not save goes along and is tried again there.
    expect(write.mock.calls.map(([, body]) => body.path)).toEqual([P, '/p/b.md']);
    expect(write).toHaveBeenLastCalledWith(H, {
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
