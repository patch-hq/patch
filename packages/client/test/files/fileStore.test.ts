import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  ApiError,
  AUTOSAVE_MS,
  MAX_CACHED_FILES,
  useFilesStore,
  type FileState,
} from '../../src/index.js';
import '../memory.js';

const read = vi.spyOn(api, 'hostFileRead');
const write = vi.spyOn(api, 'hostFileWrite');

const H = 'h1';
const P = '/p/a.md';
const key = (path = P) => `${H}\n${path}`;
const file = (path = P): FileState => useFilesStore.getState().files[key(path)]!;
const disk = (content: string, version: string, path = P) =>
  ({ path, content, size: content.length, version }) as const;
const store = () => useFilesStore.getState();

beforeEach(() => {
  vi.useFakeTimers();
  store()._reset();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe('open', () => {
  it('shows what is held at once and reads the file again in place', async () => {
    read.mockResolvedValueOnce(disk('one', 'v1'));
    await store().open(H, P);
    expect(file()).toMatchObject({ content: 'one', version: 'v1', loading: false });

    let answer!: (r: ReturnType<typeof disk>) => void;
    read.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const reopened = store().open(H, P);
    expect(file()).toMatchObject({ content: 'one', loading: true });
    answer(disk('two', 'v2'));
    await reopened;
    expect(file()).toMatchObject({ content: 'two', version: 'v2', loading: false });
  });

  it('says why a read failed and keeps what it held', async () => {
    read.mockResolvedValueOnce(disk('one', 'v1'));
    await store().open(H, P);
    read.mockRejectedValueOnce(new Error('host offline'));
    await store().open(H, P);
    expect(file()).toMatchObject({ content: 'one', error: 'host offline', loading: false });
  });

  it('ignores a read that was overtaken by a later one', async () => {
    let first!: (r: ReturnType<typeof disk>) => void;
    read.mockReturnValueOnce(new Promise((r) => (first = r)));
    const slow = store().open(H, P);
    read.mockResolvedValueOnce(disk('new', 'v2'));
    await store().open(H, P);
    first(disk('old', 'v1'));
    await slow;
    expect(file()).toMatchObject({ content: 'new', version: 'v2' });
  });
});

describe('reads that overlap', () => {
  const pending = () => {
    let answer!: (r: ReturnType<typeof disk>) => void;
    read.mockReturnValueOnce(new Promise((r) => (answer = r)));
    return (content: string, version: string) => answer(disk(content, version));
  };

  beforeEach(async () => {
    read.mockResolvedValueOnce(disk('one', 'v1'));
    await store().open(H, P);
  });

  it('shows each answer as it lands while a later read is still out', async () => {
    const [second, third] = [pending(), pending()];
    const reads = [store().invalidate(H, P, 'v2'), store().invalidate(H, P, 'v3')];
    second('two', 'v2');
    await reads[0];
    expect(file()).toMatchObject({ content: 'two', loading: true });
    third('three', 'v3');
    await reads[1];
    expect(file()).toMatchObject({ content: 'three', loading: false });
  });

  it('a read sent before a save never puts the old text back, and the disk is read again', async () => {
    const before = pending();
    const stale = store().refreshAll();
    store().edit(H, P, () => 'mine');
    write.mockResolvedValueOnce({ path: P, size: 4, version: 'v2' });
    const again = pending();
    await store().save(H, P);
    before('one', 'v1');
    await stale;
    await Promise.resolve();
    expect(file()).toMatchObject({ content: 'mine', version: 'v2', conflict: null });
    again('theirs', 'v3');
    await vi.waitFor(() => expect(file()).toMatchObject({ content: 'theirs', loading: false }));
  });

  it('a disk that goes back to the text the edit started from is no longer a conflict', async () => {
    store().edit(H, P, () => 'mine');
    read.mockResolvedValueOnce(disk('theirs', 'v2'));
    await store().invalidate(H, P, 'v2');
    expect(file().conflict).not.toBeNull();
    read.mockResolvedValueOnce(disk('one', 'v1'));
    await store().invalidate(H, P);
    expect(file()).toMatchObject({ conflict: null, dirty: true });
  });
});

describe('autosave', () => {
  beforeEach(async () => {
    read.mockResolvedValueOnce(disk('one', 'v1'));
    await store().open(H, P);
  });

  it('saves once typing pauses, over the version it was opened at', async () => {
    write.mockResolvedValueOnce({ path: P, size: 5, version: 'v2' });
    store().edit(H, P, () => 'one!');
    store().edit(H, P, () => 'one!!');
    expect(file().dirty).toBe(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS - 1);
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(H, { path: P, content: 'one!!', baseVersion: 'v1' });
    expect(file()).toMatchObject({ content: 'one!!', version: 'v2', dirty: false, saving: false });
  });

  it('typing back to the disk text leaves nothing to save', async () => {
    store().edit(H, P, () => 'changed');
    store().edit(H, P, () => 'one');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    expect(write).not.toHaveBeenCalled();
    expect(file().dirty).toBe(false);
  });

  it('save now writes without waiting, and an edit made while saving is saved after', async () => {
    let finish!: (r: { path: string; size: number; version: string }) => void;
    write.mockReturnValueOnce(new Promise((r) => (finish = r)));
    write.mockResolvedValueOnce({ path: P, size: 9, version: 'v3' });
    store().edit(H, P, () => 'first');
    const saving = store().save(H, P);
    expect(file().saving).toBe(true);
    store().edit(H, P, () => 'second');
    finish({ path: P, size: 5, version: 'v2' });
    await saving;
    expect(write).toHaveBeenNthCalledWith(2, H, { path: P, content: 'second', baseVersion: 'v2' });
    expect(file()).toMatchObject({ content: 'second', version: 'v3', dirty: false });
  });

  it('a failed save says why and keeps the text', async () => {
    write.mockRejectedValueOnce(new Error('disk full'));
    store().edit(H, P, () => 'keep me');
    await store().save(H, P);
    expect(file()).toMatchObject({ dirty: true, saveError: 'disk full', saving: false });
    write.mockResolvedValueOnce({ path: P, size: 7, version: 'v2' });
    await store().save(H, P);
    expect(file()).toMatchObject({ dirty: false, saveError: null, version: 'v2' });
  });

  it('a save refused as stale reads the disk and holds both sides', async () => {
    write.mockRejectedValueOnce(new ApiError(409, 'conflict', { error: 'conflict' }));
    read.mockResolvedValueOnce(disk('elsewhere', 'v9'));
    store().edit(H, P, () => 'mine');
    await store().save(H, P);
    expect(file()).toMatchObject({
      dirty: true,
      conflict: { content: 'elsewhere', version: 'v9' },
    });
  });
});

describe('the disk changing', () => {
  beforeEach(async () => {
    read.mockResolvedValueOnce(disk('one', 'v1'));
    await store().open(H, P);
  });

  it('without edits reloads in place', async () => {
    read.mockResolvedValueOnce(disk('two', 'v2'));
    await store().invalidate(H, P);
    expect(file()).toMatchObject({ content: 'two', version: 'v2', conflict: null });
  });

  it('does not read a version it already holds', async () => {
    await store().invalidate(H, P, 'v1');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('under unsaved edits becomes a conflict and stops autosaving', async () => {
    store().edit(H, P, () => 'mine');
    read.mockResolvedValueOnce(disk('theirs', 'v2'));
    await store().invalidate(H, P);
    expect(file()).toMatchObject({
      content: 'one',
      dirty: true,
      conflict: { content: 'theirs', version: 'v2' },
    });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    expect(write).not.toHaveBeenCalled();
  });

  it('the next edit settles a conflict: the disk is the base and autosave resumes', async () => {
    let text = 'mine';
    store().edit(H, P, () => text);
    read.mockResolvedValueOnce(disk('theirs', 'v2'));
    await store().invalidate(H, P);
    write.mockResolvedValueOnce({ path: P, size: 6, version: 'v3' });
    text = 'merged';
    store().edit(H, P, () => text);
    expect(file()).toMatchObject({ content: 'theirs', version: 'v2', conflict: null });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(write).toHaveBeenCalledWith(H, { path: P, content: 'merged', baseVersion: 'v2' });
    expect(file()).toMatchObject({ content: 'merged', version: 'v3', dirty: false });
  });

  it('undoing back to the disk text settles a conflict without writing', async () => {
    store().edit(H, P, () => 'mine');
    read.mockResolvedValueOnce(disk('theirs', 'v2'));
    await store().invalidate(H, P);
    store().edit(H, P, () => 'theirs');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(write).not.toHaveBeenCalled();
    expect(file()).toMatchObject({
      content: 'theirs',
      version: 'v2',
      dirty: false,
      conflict: null,
    });
  });

  it('release saves what the editor held and keeps it until the save lands', async () => {
    let text = 'closing';
    store().edit(H, P, () => text);
    write.mockResolvedValueOnce({ path: P, size: 7, version: 'v2' });
    const released = store().release(H, P);
    text = 'editor gone';
    await released;
    expect(write).toHaveBeenCalledWith(H, { path: P, content: 'closing', baseVersion: 'v1' });
    expect(file()).toMatchObject({ content: 'closing', dirty: false });
    await store().release(H, P);
  });

  it('refreshAll reads every held file again', async () => {
    read.mockResolvedValue(disk('later', 'v5'));
    store().refreshAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(file()).toMatchObject({ content: 'later', version: 'v5' });
  });

  it('tracks an agent writing the file', () => {
    store().setAgentEditing(H, P, true);
    expect(file().agentEditing).toBe(true);
    store().setAgentEditing(H, P, false);
    expect(file().agentEditing).toBe(false);
  });
});

describe('the cache', () => {
  it('drops the least recently opened file past the limit, never one with unsaved edits', async () => {
    read.mockImplementation(async (_h, path) => disk('x', 'v', path));
    await store().open(H, '/p/keep.md');
    store().edit(H, '/p/keep.md', () => 'unsaved');
    for (let i = 0; i < MAX_CACHED_FILES + 5; i++) {
      vi.setSystemTime(i + 1);
      await store().open(H, `/p/f${i}.md`);
    }
    const held = Object.keys(store().files);
    expect(held.length).toBeLessThanOrEqual(MAX_CACHED_FILES + 1);
    expect(held).toContain(key('/p/keep.md'));
    expect(held).not.toContain(key('/p/f0.md'));
    expect(held).toContain(key(`/p/f${MAX_CACHED_FILES + 4}.md`));
  });

  it('refuses to edit a file that was never opened', () => {
    expect(() => store().edit(H, '/nope', () => 'x')).toThrow(/not open/);
  });
});

describe('review fixes', () => {
  beforeEach(() => {
    read.mockReset();
    write.mockReset();
  });

  const opened = async (path = P) => {
    read.mockResolvedValueOnce(disk('one', 'v1', path));
    await store().open(H, path, { mounted: true });
  };

  it('never evicts a file with a mounted editor, and may once it is released', async () => {
    await opened();
    for (let i = 0; i < MAX_CACHED_FILES + 5; i++) {
      read.mockResolvedValueOnce(disk('x', 'v1', `/p/f${i}.md`));
      await store().open(H, `/p/f${i}.md`);
    }
    expect(store().files[key()]).toBeDefined();
    await store().release(H, P);
    read.mockResolvedValueOnce(disk('x', 'v1', '/p/last.md'));
    await store().open(H, '/p/last.md');
    expect(store().files[key()]).toBeUndefined();
  });

  it('keeps the file while one of two editors is still mounted', async () => {
    await opened();
    read.mockResolvedValueOnce(disk('one', 'v1'));
    await store().open(H, P, { mounted: true });
    let text = 'draft';
    store().edit(H, P, () => text);
    write.mockRejectedValueOnce(new Error('offline'));
    await store().release(H, P);
    expect(file().draft).toBeNull();
    text = 'later';
    write.mockRejectedValueOnce(new Error('offline'));
    await store().release(H, P);
    expect(file().draft).toBe('later');
  });

  it('freezes the text of a release whose save failed as the draft, until the next edit', async () => {
    await opened();
    let text = 'unsaved';
    store().edit(H, P, () => text);
    write.mockRejectedValueOnce(new Error('offline'));
    await store().release(H, P);
    text = 'editor gone';
    expect(file()).toMatchObject({ dirty: true, draft: 'unsaved', content: 'one' });
    store().edit(H, P, () => 'typed again');
    expect(file().draft).toBeNull();
  });

  it('a saved release leaves no draft', async () => {
    await opened();
    store().edit(H, P, () => 'ok');
    write.mockResolvedValueOnce({ path: P, size: 2, version: 'v2' });
    await store().release(H, P);
    expect(file().draft).toBeNull();
  });

  it('keep mine rebases the text onto the disk version and saves it', async () => {
    await opened();
    write.mockRejectedValueOnce(new ApiError(409, 'conflict', { error: 'conflict' }));
    read.mockResolvedValueOnce(disk('elsewhere', 'v9'));
    store().edit(H, P, () => 'mine');
    await store().save(H, P);
    expect(file().conflict).not.toBeNull();
    write.mockResolvedValueOnce({ path: P, size: 4, version: 'v10' });
    await store().keepMine(H, P);
    expect(write).toHaveBeenLastCalledWith(H, { path: P, content: 'mine', baseVersion: 'v9' });
    expect(file()).toMatchObject({ conflict: null, dirty: false, version: 'v10', saveError: null });
  });

  it('keep mine with no conflict just saves', async () => {
    await opened();
    store().edit(H, P, () => 'plain');
    write.mockResolvedValueOnce({ path: P, size: 5, version: 'v2' });
    await store().keepMine(H, P);
    expect(file()).toMatchObject({ dirty: false, version: 'v2' });
  });

  it('clears a conflict that is the version its own save returned', async () => {
    await opened();
    let answer!: (r: { path: string; size: number; version: string }) => void;
    write.mockReturnValueOnce(new Promise((r) => (answer = r)));
    store().edit(H, P, () => 'mine');
    const saving = store().save(H, P);
    read.mockResolvedValueOnce(disk('mine', 'v2'));
    await store().invalidate(H, P);
    expect(file().conflict).toEqual({ content: 'mine', version: 'v2' });
    answer({ path: P, size: 4, version: 'v2' });
    await saving;
    expect(file()).toMatchObject({ conflict: null, dirty: false, version: 'v2' });
  });

  it('keeps a conflict that is another version than the save returned', async () => {
    await opened();
    let answer!: (r: { path: string; size: number; version: string }) => void;
    write.mockReturnValueOnce(new Promise((r) => (answer = r)));
    store().edit(H, P, () => 'mine');
    const saving = store().save(H, P);
    read.mockResolvedValueOnce(disk('theirs', 'v7'));
    await store().invalidate(H, P);
    answer({ path: P, size: 4, version: 'v2' });
    await saving;
    expect(file().conflict).toEqual({ content: 'theirs', version: 'v7' });
  });

  it('flushAll saves every file with unsaved text, with keepalive', async () => {
    await opened();
    await opened('/p/b.md');
    store().edit(H, P, () => 'one!');
    write.mockResolvedValueOnce({ path: P, size: 4, version: 'v2' });
    await store().flushAll();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      H,
      { path: P, content: 'one!', baseVersion: 'v1' },
      { keepalive: true },
    );
  });

  it('rename moves the entry and its unsaved text to the new path and saves it there', async () => {
    await opened();
    store().edit(H, P, () => 'edited');
    write.mockResolvedValueOnce({ path: '/p/z.md', size: 6, version: 'v2' });
    await store().rename(H, P, '/p/z.md');
    expect(store().files[key()]).toBeUndefined();
    expect(write).toHaveBeenCalledWith(H, {
      path: '/p/z.md',
      content: 'edited',
      baseVersion: 'v1',
    });
    expect(file('/p/z.md')).toMatchObject({ path: '/p/z.md', dirty: false, version: 'v2' });
    await store().release(H, P);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('rename of a clean or unknown file only moves it', async () => {
    await store().rename(H, '/nope', '/nope2');
    expect(store().files[key('/nope2')]).toBeUndefined();
    await opened();
    await store().rename(H, P, '/p/z.md');
    expect(file('/p/z.md')).toMatchObject({ content: 'one', dirty: false });
    expect(write).not.toHaveBeenCalled();
  });

  it('a renamed folder takes the held files inside it, and no lookalike', async () => {
    await opened('/p/a/one.md');
    await opened('/p/ab.md');
    await store().rename(H, '/p/a', '/p/b');
    expect(file('/p/b/one.md').path).toBe('/p/b/one.md');
    expect(store().files[key('/p/a/one.md')]).toBeUndefined();
    expect(file('/p/ab.md').path).toBe('/p/ab.md');
  });

  it('unsaved text whose save fails after a rename is there for the next editor', async () => {
    await opened();
    store().edit(H, P, () => 'edited');
    write.mockRejectedValueOnce(new Error('disk full'));
    await store().rename(H, P, '/p/z.md');
    expect(file('/p/z.md')).toMatchObject({ dirty: true, draft: 'edited', saveError: 'disk full' });
  });

  it('a draft with no editor behind it survives a rename', async () => {
    await opened();
    useFilesStore.setState((s) => ({
      files: { ...s.files, [key()]: { ...s.files[key()]!, dirty: true, draft: 'left' } },
    }));
    await store().rename(H, P, '/p/z.md');
    expect(file('/p/z.md').draft).toBe('left');
  });

  it('settle saves the unsaved files inside a folder', async () => {
    await opened();
    store().edit(H, P, () => 'edited');
    write.mockResolvedValueOnce({ path: P, size: 6, version: 'v2' });
    await store().settle(H, '/p');
    expect(file()).toMatchObject({ dirty: false, version: 'v2' });
  });

  it('forget drops the entry, its text and its pending save', async () => {
    await opened();
    store().edit(H, P, () => 'doomed');
    store().forget(H, P);
    expect(store().files[key()]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    await store().release(H, P);
    expect(write).not.toHaveBeenCalled();
  });
});
