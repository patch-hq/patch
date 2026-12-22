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
