// The content of every file a surface has opened, as the host last said it (spec/14 § Files).
//
// A file is held as its disk text and version, plus the user's unsaved text (`draft`) when there is
// any. Opening shows what is held at once and re-reads it in place. A write carries the version the
// edit started from; when the disk moved under unsaved text the store holds both sides (`conflict`)
// until the surface settles it with `resolve`. Autosave is the one timer here.

import { create } from 'zustand';
import { ApiError } from '../rest/request.js';
import { api } from '../rest/endpoints/index.js';
import { fileKey } from './keys.js';

/** How long typing must pause before the edit is saved. */
export const AUTOSAVE_MS = 1000;
/** Files kept after they are closed, and the text they may hold between them. */
export const MAX_CACHED_FILES = 100;
export const MAX_CACHED_CHARS = 64 * 1024 * 1024;

export interface FileState {
  hostId: string;
  path: string;
  /** The disk text as last read or saved; null until the first read lands. */
  content: string | null;
  version: string | null;
  /** The user's unsaved text; null when the editor matches the disk. */
  draft: string | null;
  loading: boolean;
  /** Why the last read failed. The held content stays. */
  error: string | null;
  saving: boolean;
  /** Why the last save failed. The draft stays and the next edit tries again. */
  saveError: string | null;
  /** The disk changed under the draft: its text and version. */
  conflict: { content: string; version: string } | null;
  /** An agent is writing the file now. */
  agentEditing: boolean;
  touchedAt: number;
}

interface FilesState {
  files: Record<string, FileState>;
  /** Show what is held and read the file again. */
  open(hostId: string, path: string): Promise<void>;
  /** Replace the user's text; saves once typing pauses. */
  edit(hostId: string, path: string, text: string): void;
  /** Save now (blur, tab close, ⌘S). */
  save(hostId: string, path: string): Promise<void>;
  /** Settle a conflict on `text`, the merged result. The disk version becomes the base. */
  resolve(hostId: string, path: string, text: string): void;
  /** The disk may have changed: read it again unless `version` is what is held. */
  invalidate(hostId: string, path: string, version?: string): Promise<void>;
  setAgentEditing(hostId: string, path: string, editing: boolean): void;
  /** Read every held file again, after a gap in what this surface heard. */
  refreshAll(): void;
  _reset(): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const reads = new Map<string, number>();
const writes = new Map<string, Promise<void>>();

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const useFilesStore = create<FilesState>((set, get) => {
  const patch = (key: string, change: Partial<FileState>): void =>
    set((s) => {
      const held = s.files[key];
      return held ? { files: { ...s.files, [key]: { ...held, ...change } } } : s;
    });

  const evict = (): void => {
    const { files } = get();
    const idle = Object.entries(files)
      .filter(([, f]) => f.draft === null && f.conflict === null && !f.saving)
      .sort(([, a], [, b]) => a.touchedAt - b.touchedAt);
    let count = Object.keys(files).length;
    let chars = Object.values(files).reduce((n, f) => n + (f.content?.length ?? 0), 0);
    const drop: string[] = [];
    for (const [key, f] of idle.slice(0, -1)) {
      if (count <= MAX_CACHED_FILES && chars <= MAX_CACHED_CHARS) break;
      drop.push(key);
      count--;
      chars -= f.content?.length ?? 0;
    }
    if (drop.length === 0) return;
    set((s) => {
      const next = { ...s.files };
      for (const key of drop) delete next[key];
      return { files: next };
    });
  };

  const read = async (hostId: string, path: string): Promise<void> => {
    const key = fileKey(hostId, path);
    const mine = (reads.get(key) ?? 0) + 1;
    reads.set(key, mine);
    patch(key, { loading: true });
    try {
      const disk = await api.hostFileRead(hostId, path);
      if (reads.get(key) !== mine) return;
      const held = get().files[key];
      if (!held) return;
      if (held.version === disk.version) {
        patch(key, { loading: false, error: null });
      } else if (held.draft === null) {
        patch(key, {
          content: disk.content,
          version: disk.version,
          loading: false,
          error: null,
          conflict: null,
        });
      } else {
        patch(key, {
          loading: false,
          error: null,
          conflict: { content: disk.content, version: disk.version },
        });
      }
    } catch (err) {
      if (reads.get(key) === mine) patch(key, { loading: false, error: messageOf(err) });
    }
  };

  const write = async (hostId: string, path: string): Promise<void> => {
    const key = fileKey(hostId, path);
    for (;;) {
      const held = get().files[key];
      if (!held || held.draft === null || held.conflict !== null || held.version === null) return;
      const sent = held.draft;
      patch(key, { saving: true });
      try {
        const done = await api.hostFileWrite(hostId, {
          path,
          content: sent,
          baseVersion: held.version,
        });
        const now = get().files[key];
        if (!now) return;
        patch(key, {
          content: sent,
          version: done.version,
          draft: now.draft === sent ? null : now.draft,
          saving: false,
          saveError: null,
        });
        if (get().files[key]?.draft === null) return;
      } catch (err) {
        patch(key, { saving: false, saveError: messageOf(err) });
        if (err instanceof ApiError && err.code === 'conflict') await read(hostId, path);
        return;
      }
    }
  };

  return {
    files: {},
    async open(hostId, path) {
      const key = fileKey(hostId, path);
      set((s) => ({
        files: {
          ...s.files,
          [key]: {
            hostId,
            path,
            content: null,
            version: null,
            draft: null,
            loading: false,
            error: null,
            saving: false,
            saveError: null,
            conflict: null,
            agentEditing: false,
            ...s.files[key],
            touchedAt: Date.now(),
          },
        },
      }));
      evict();
      await read(hostId, path);
    },
    edit(hostId, path, text) {
      const key = fileKey(hostId, path);
      const held = get().files[key];
      if (!held) throw new Error(`edit of a file that is not open: ${path}`);
      patch(key, { draft: text === held.content ? null : text });
      clearTimeout(timers.get(key));
      timers.delete(key);
      if (text !== held.content && held.conflict === null) {
        timers.set(
          key,
          setTimeout(() => {
            timers.delete(key);
            void get().save(hostId, path);
          }, AUTOSAVE_MS),
        );
      }
    },
    save(hostId, path) {
      const key = fileKey(hostId, path);
      clearTimeout(timers.get(key));
      timers.delete(key);
      const running = writes.get(key);
      if (running) return running;
      const run = write(hostId, path).finally(() => writes.delete(key));
      writes.set(key, run);
      return run;
    },
    resolve(hostId, path, text) {
      const key = fileKey(hostId, path);
      const held = get().files[key];
      if (!held?.conflict) throw new Error(`no conflict to resolve on ${path}`);
      patch(key, {
        content: held.conflict.content,
        version: held.conflict.version,
        conflict: null,
        draft: text === held.conflict.content ? null : text,
      });
      if (text !== held.conflict.content) void get().save(hostId, path);
    },
    invalidate(hostId, path, version) {
      const held = get().files[fileKey(hostId, path)];
      if (!held || held.version === version) return Promise.resolve();
      return read(hostId, path);
    },
    setAgentEditing(hostId, path, editing) {
      patch(fileKey(hostId, path), { agentEditing: editing });
    },
    refreshAll() {
      for (const f of Object.values(get().files)) void read(f.hostId, f.path);
    },
    _reset() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      reads.clear();
      writes.clear();
      set({ files: {} });
    },
  };
});
