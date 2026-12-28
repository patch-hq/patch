// The content of every file a surface has opened, as the host last said it (spec/14 § Files).
//
// A file is held as its disk text and version. The user's unsaved text stays in the editor: the
// store holds only that there is some (`dirty`) and a way to read it, so typing in a large file
// costs nothing until a save. Opening shows what is held at once and re-reads it in place. A write
// carries the version the edit started from. When the disk moves under unsaved text the store holds
// the disk side (`conflict`) and stops saving; the editor shows it as the change baseline, and the
// user's next edit or Undo settles it: the text then is the result, based on the disk version.
// Autosave is the one timer here.

import { createAccountStore } from '../stores/accountStore.js';
import { createSignal } from '../connection/signal.js';
import { ApiError } from '../rest/request.js';
import { api } from '../rest/endpoints/index.js';
import { fileErrorText } from './errorText.js';
import { fileKey, isUnder } from './keys.js';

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
  /** The editor holds text that is not on the disk. */
  dirty: boolean;
  /** The unsaved text a closed editor left behind; the next editor starts from it, not from `content`. */
  draft: string | null;
  loading: boolean;
  /** Why the last read failed. The held content stays. */
  error: string | null;
  saving: boolean;
  /** Why the last save failed. The draft stays and the next edit tries again. */
  saveError: string | null;
  /** The disk changed under unsaved text: the disk's text and version. */
  conflict: { content: string; version: string } | null;
  /** An agent is writing the file now. */
  agentEditing: boolean;
  touchedAt: number;
}

interface FilesState {
  files: Record<string, FileState>;
  /** Show what is held and read the file again. An editor passes `mounted` and pairs it with `release`. */
  open(hostId: string, path: string, opts?: { mounted?: boolean }): Promise<void>;
  /** The user changed the text, which `source` reads; saves once typing pauses. Settles a conflict. */
  edit(hostId: string, path: string, source: () => string): void;
  /** Save now (blur, ⌘S). `keepalive` lets the request outlive a closing page. */
  save(hostId: string, path: string, opts?: { keepalive?: boolean }): Promise<void>;
  /** Save every file with unsaved text, for a page that is going away. */
  flushAll(): Promise<void>;
  /** The conflict is settled in favour of the unsaved text: it is saved over the disk's version. */
  keepMine(hostId: string, path: string): Promise<void>;
  /** The editor is going away: save what it holds, and keep that text until the save lands. */
  release(hostId: string, path: string): Promise<void>;
  /** Save `path`, or every held file inside it when it is a folder. */
  settle(hostId: string, path: string): Promise<void>;
  /** `path` was renamed: it, or the held files inside it, and their unsaved text now belong to `to`, and are saved there. */
  rename(hostId: string, path: string, to: string): Promise<void>;
  /** The file was deleted, or its unsaved text discarded: nothing of it is kept. */
  forget(hostId: string, path: string): void;
  /** The disk may have changed: read it again unless `version` is what is held. */
  invalidate(hostId: string, path: string, version?: string): Promise<void>;
  setAgentEditing(hostId: string, path: string, editing: boolean): void;
  /** The files with an editor mounted, by host. */
  mounted(): Map<string, string[]>;
  /** Read every held file again, after a gap in what this surface heard. */
  refreshAll(): void;
  _reset(): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const reads = new Map<string, number>();
/** Per file, the newest read that no longer matters: its answer, or something newer, is held. */
const settled = new Map<string, number>();
const writes = new Map<string, Promise<void>>();
const sources = new Map<string, () => string>();
/** Editors mounted on each file; a file with one is never evicted. */
const mounted = new Map<string, number>();

/** A file's first editor mounted, or its last one went: the host it is on. */
export const mountedChanged = createSignal<string>();

function mount(hostId: string, path: string, by: 1 | -1): number {
  const key = fileKey(hostId, path);
  const before = mounted.get(key) ?? 0;
  const count = Math.max(before + by, 0);
  if (count > 0) mounted.set(key, count);
  else mounted.delete(key);
  if (before > 0 !== count > 0) mountedChanged.emit(hostId);
  return count;
}

export const useFilesStore = createAccountStore<FilesState>((set, get) => {
  const patch = (key: string, change: Partial<FileState>): void =>
    set((s) => {
      const held = s.files[key];
      return held ? { files: { ...s.files, [key]: { ...held, ...change } } } : s;
    });

  const evict = (): void => {
    const { files } = get();
    const idle = Object.entries(files)
      .filter(([key, f]) => !f.dirty && f.conflict === null && !f.saving && !mounted.get(key))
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

  /** A conflict settled: the disk's version is the one the text is now based on. */
  const rebase = (held: FileState): Partial<FileState> =>
    held.conflict
      ? { content: held.conflict.content, version: held.conflict.version, conflict: null }
      : {};

  const read = async (hostId: string, path: string): Promise<void> => {
    const key = fileKey(hostId, path);
    const mine = (reads.get(key) ?? 0) + 1;
    reads.set(key, mine);
    patch(key, { loading: true });
    try {
      const disk = await api.hostFileRead(hostId, path);
      const held = get().files[key];
      if (!held || mine <= (settled.get(key) ?? 0)) return;
      settled.set(key, mine);
      const loading = reads.get(key) !== mine;
      if (held.version === disk.version) {
        patch(key, { loading, error: null, conflict: null });
      } else if (!held.dirty) {
        patch(key, {
          content: disk.content,
          version: disk.version,
          loading,
          error: null,
          conflict: null,
        });
      } else {
        patch(key, {
          loading,
          error: null,
          conflict: { content: disk.content, version: disk.version },
        });
      }
    } catch (err) {
      if (reads.get(key) === mine) patch(key, { loading: false, error: fileErrorText(err) });
    }
  };

  const write = async (
    hostId: string,
    path: string,
    opts: { keepalive?: boolean } = {},
  ): Promise<void> => {
    const key = fileKey(hostId, path);
    for (;;) {
      const held = get().files[key];
      const source = sources.get(key);
      if (!held || !held.dirty || held.conflict !== null || held.version === null || !source)
        return;
      const sent = source();
      if (sent === held.content) {
        patch(key, { dirty: false, draft: null, saveError: null });
        return;
      }
      patch(key, { saving: true });
      try {
        const body = { path, content: sent, baseVersion: held.version };
        const done = await (opts.keepalive
          ? api.hostFileWrite(hostId, body, { keepalive: true })
          : api.hostFileWrite(hostId, body));
        const now = get().files[key];
        if (!now) return;
        const unchanged = sources.get(key)?.() === sent;
        patch(key, {
          content: sent,
          version: done.version,
          dirty: !unchanged,
          ...(unchanged && { draft: null }),
          saving: false,
          saveError: null,
          // A disk change heard before this answer can be our own save.
          ...(now.conflict?.version === done.version && { conflict: null }),
        });
        if (now.loading) {
          // A read sent before this save may answer with the text it replaced.
          settled.set(key, reads.get(key)!);
          void read(hostId, path);
        }
        if (unchanged) return;
      } catch (err) {
        patch(key, { saving: false, saveError: fileErrorText(err) });
        if (err instanceof ApiError && err.code === 'conflict') await read(hostId, path);
        return;
      }
    }
  };

  const heldIn = (hostId: string, path: string): FileState[] =>
    Object.values(get().files).filter((f) => f.hostId === hostId && isUnder(f.path, path));

  return {
    files: {},
    async open(hostId, path, opts) {
      const key = fileKey(hostId, path);
      if (opts?.mounted) mount(hostId, path, 1);
      set((s) => ({
        files: {
          ...s.files,
          [key]: {
            hostId,
            path,
            content: null,
            version: null,
            dirty: false,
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
    edit(hostId, path, source) {
      const key = fileKey(hostId, path);
      const held = get().files[key];
      if (!held) throw new Error(`edit of a file that is not open: ${path}`);
      sources.set(key, source);
      patch(key, { dirty: true, draft: null, ...rebase(held) });
      clearTimeout(timers.get(key));
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          void get().save(hostId, path);
        }, AUTOSAVE_MS),
      );
    },
    save(hostId, path, opts) {
      const key = fileKey(hostId, path);
      clearTimeout(timers.get(key));
      timers.delete(key);
      const running = writes.get(key);
      if (running) return running;
      const run = write(hostId, path, opts).finally(() => writes.delete(key));
      writes.set(key, run);
      return run;
    },
    async flushAll() {
      const dirty = Object.values(get().files).filter((f) => f.dirty);
      await Promise.all(dirty.map((f) => get().save(f.hostId, f.path, { keepalive: true })));
    },
    keepMine(hostId, path) {
      const key = fileKey(hostId, path);
      const held = get().files[key];
      if (held?.conflict) patch(key, rebase(held));
      return get().save(hostId, path);
    },
    async release(hostId, path) {
      const key = fileKey(hostId, path);
      const left = mount(hostId, path, -1);
      const source = sources.get(key);
      if (!source || left > 0) return;
      const text = source();
      sources.set(key, () => text);
      if (get().files[key]?.dirty) patch(key, { draft: text });
      await get().save(hostId, path);
      if (!get().files[key]?.dirty) sources.delete(key);
    },
    async settle(hostId, path) {
      await Promise.all(heldIn(hostId, path).map((f) => get().save(hostId, f.path)));
    },
    async rename(hostId, path, to) {
      const moved = heldIn(hostId, path).map((f) => ({
        file: f,
        from: fileKey(hostId, f.path),
        path: to + f.path.slice(path.length),
      }));
      for (const { file, from, path: next } of moved) {
        const key = fileKey(hostId, next);
        clearTimeout(timers.get(from));
        timers.delete(from);
        reads.delete(from);
        settled.delete(from);
        // Editors keep their own mount counts: the old one releases under the old name, and the one
        // on the new name starts from the text it held.
        const text = sources.get(from)?.();
        sources.delete(from);
        if (text !== undefined) sources.set(key, () => text);
        set((s) => {
          const files = { ...s.files };
          delete files[from];
          files[key] = { ...file, path: next, draft: file.dirty ? (text ?? file.draft) : null };
          return { files };
        });
      }
      await Promise.all(moved.filter((m) => m.file.dirty).map((m) => get().save(hostId, m.path)));
    },
    forget(hostId, path) {
      const key = fileKey(hostId, path);
      clearTimeout(timers.get(key));
      timers.delete(key);
      reads.delete(key);
      settled.delete(key);
      writes.delete(key);
      sources.delete(key);
      if (mounted.delete(key)) mountedChanged.emit(hostId);
      set((s) => {
        const next = { ...s.files };
        delete next[key];
        return { files: next };
      });
    },
    invalidate(hostId, path, version) {
      const held = get().files[fileKey(hostId, path)];
      if (!held || held.version === version) return Promise.resolve();
      return read(hostId, path);
    },
    setAgentEditing(hostId, path, editing) {
      patch(fileKey(hostId, path), { agentEditing: editing });
    },
    mounted() {
      const byHost = new Map<string, string[]>();
      for (const key of mounted.keys()) {
        const [hostId, path] = key.split('\n') as [string, string];
        byHost.set(hostId, [...(byHost.get(hostId) ?? []), path]);
      }
      return byHost;
    },
    refreshAll() {
      for (const f of Object.values(get().files)) void read(f.hostId, f.path);
    },
    _reset() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      reads.clear();
      settled.clear();
      writes.clear();
      sources.clear();
      mounted.clear();
      set({ files: {} });
    },
  };
});
