// Claude Code's memory files kept in step with the account's (spec/02 § Memories).
//
// The server holds every memory; this host writes them into its own Claude
// project folders (`~/.claude/projects/<folder>/memory/`) and reports what
// Claude Code writes there. Nothing runs on a timer: files are read when the
// link comes up and when a turn in a project ends, and written when the server
// sends a change.
//
// The manifest remembers, for each file this host holds, the memory it is, its
// revision and a hash of the text as last synced. A file whose hash still
// matches is the server's; one that differs was changed here and is sent. What
// the host writes from the server updates the manifest first, so it is never
// sent back. A file written here and not yet in the manifest is never
// overwritten by a server memory of the same name; it is sent, and the server
// decides whether the two are one memory or two.

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import {
  ACCOUNT_MEMORY_SCOPE,
  isMemoryFileName,
  parseMemoryFile,
  type MemoryChange,
  type MemoryChangesEvent,
  type WireEvent,
} from '@patch/wire';
import { encodeFolder } from './history.js';
import { keyOfFolder, keyOfProjectDir } from './memoryProject.js';
import type { SdkBackend } from './sdkBackend.js';

const INDEX_FILE = 'MEMORY.md';

interface Held {
  id: string;
  rev: number;
  hash: string;
}

interface Manifest {
  /** The server's position this host has applied everything up to. */
  since: number;
  /** Claude project folders this host keeps memories in, with their project keys. */
  dirs: Record<string, string>;
  /** `<folder>/<file>` to the memory it is. */
  files: Record<string, Held>;
}

export interface MemorySyncDeps {
  hostId: string;
  logger: Logger;
  /** `~/.claude/projects`. */
  projectsRoot: string;
  manifestPath: string;
  send: (event: WireEvent) => void;
}

const hashOf = (text: string): string => createHash('sha1').update(text).digest('hex');

function loadManifest(path: string): Manifest {
  if (!existsSync(path)) return { since: 0, dirs: {}, files: {} };
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
}

export function createMemorySync(deps: MemorySyncDeps) {
  const { hostId, logger, projectsRoot, manifestPath, send } = deps;
  const manifest = loadManifest(manifestPath);

  const save = (): void => {
    const tmp = `${manifestPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(manifest), 'utf8');
    renameSync(tmp, manifestPath);
  };
  /**
   * Files last found equal to the server's, by their size and mtime. This sync is their only owner: a file read again
   * is one whose size or mtime moved, and a report that finds one unchanged skips reading it (every turn's end and every
   * reconnect reads every file otherwise). A file reported as new or changed is not here, so it is read next time too.
   */
  const inStep = new Map<string, string>();
  const stamp = (path: string): string => {
    const st = statSync(path);
    return `${st.size}:${st.mtimeMs}`;
  };
  const memoryDir = (dir: string): string => join(projectsRoot, dir, 'memory');
  const slot = (dir: string, file: string): string => `${dir}/${file}`;
  const filesIn = (dir: string): string[] => {
    try {
      return readdirSync(memoryDir(dir)).filter(isMemoryFileName);
    } catch {
      return [];
    }
  };

  /** The folders a change to `scope` belongs in. */
  const dirsFor = (scope: string): string[] =>
    Object.entries(manifest.dirs)
      .filter(([, key]) => scope === ACCOUNT_MEMORY_SCOPE || key === scope)
      .map(([dir]) => dir);

  /** Index changes waiting for the end of the batch: a file's line is added (its text) or dropped (null). */
  const indexEdits = new Map<string, Map<string, string | null>>();
  const editIndex = (dir: string, file: string, text: string | null): void => {
    const edits = indexEdits.get(dir) ?? new Map<string, string | null>();
    edits.set(file, text);
    indexEdits.set(dir, edits);
  };

  /** `MEMORY.md` carries a line for each memory file: a written file gains its line if it has none, a removed one loses it. One read and one write per folder, however many files changed. */
  function flushIndexes(): void {
    for (const [dir, edits] of indexEdits) {
      const path = join(memoryDir(dir), INDEX_FILE);
      const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
      const listed = new Set<string>();
      for (const line of lines) {
        const m = /\(([^()]+\.md)\)/.exec(line);
        if (m?.[1] !== undefined) listed.add(m[1]);
      }
      const dropped = new Set([...edits].filter(([, t]) => t === null).map(([f]) => f));
      const kept = lines.filter((line) => {
        const m = /\(([^()]+\.md)\)/.exec(line);
        return m?.[1] === undefined || !dropped.has(m[1]);
      });
      let changed = kept.length !== lines.length;
      if (kept.at(-1) === '') kept.pop();
      for (const [file, text] of edits) {
        if (text === null || listed.has(file)) continue;
        const { name, description } = parseMemoryFile(text);
        kept.push(`- [${name || file}](${file})${description ? ` — ${description}` : ''}`);
        changed = true;
      }
      if (changed) writeFileSync(path, [...kept, ''].join('\n'), 'utf8');
    }
    indexEdits.clear();
  }

  function write(dir: string, change: MemoryChange): void {
    const target = join(memoryDir(dir), change.file);
    mkdirSync(memoryDir(dir), { recursive: true });
    const tmp = `${target}.tmp.${process.pid}`;
    writeFileSync(tmp, change.text, 'utf8');
    renameSync(tmp, target);
    manifest.files[slot(dir, change.file)] = {
      id: change.id,
      rev: change.rev,
      hash: hashOf(change.text),
    };
    editIndex(dir, change.file, change.text);
  }

  function remove(dir: string, file: string): void {
    rmSync(join(memoryDir(dir), file), { force: true });
    delete manifest.files[slot(dir, file)];
    editIndex(dir, file, null);
  }

  /** One server memory into one folder, leaving anything this host changed since it last synced. */
  function applyTo(dir: string, change: MemoryChange): void {
    const held = manifest.files[slot(dir, change.file)];
    const path = join(memoryDir(dir), change.file);
    const local = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (change.deleted) {
      const byId = Object.entries(manifest.files).find(
        ([key, h]) => key.startsWith(`${dir}/`) && h.id === change.id,
      );
      if (!byId) return;
      const file = byId[0].slice(dir.length + 1);
      const text = existsSync(join(memoryDir(dir), file))
        ? readFileSync(join(memoryDir(dir), file), 'utf8')
        : null;
      if (text === null || hashOf(text) === byId[1].hash) remove(dir, file);
      else delete manifest.files[byId[0]];
      return;
    }
    if (local === null) {
      if (held === undefined) write(dir, change);
      return;
    }
    if (held?.id === change.id) {
      if (held.rev < change.rev && hashOf(local) === held.hash) write(dir, change);
      return;
    }
    if (held === undefined && hashOf(local) === hashOf(change.text)) {
      manifest.files[slot(dir, change.file)] = {
        id: change.id,
        rev: change.rev,
        hash: hashOf(local),
      };
    }
  }

  /** A file this host sent, now answered by the server: it takes the id and revision, and the name if the server changed it. */
  function takeAck(change: MemoryChange & { from: NonNullable<MemoryChange['from']> }): void {
    const { file: sent } = change.from;
    for (const [dir, key] of Object.entries(manifest.dirs)) {
      if (key !== change.from.project) continue;
      const path = join(memoryDir(dir), sent);
      const held = manifest.files[slot(dir, sent)];
      if (!existsSync(path) || (held !== undefined && held.id !== change.id)) continue;
      if (hashOf(readFileSync(path, 'utf8')) !== hashOf(change.text)) continue;
      if (change.file === sent) {
        manifest.files[slot(dir, sent)] = {
          id: change.id,
          rev: change.rev,
          hash: hashOf(change.text),
        };
      } else {
        remove(dir, sent);
        write(dir, change);
      }
    }
  }

  /** What changed in one folder since it was last synced, sent as one frame. */
  function report(dir: string): void {
    const key = manifest.dirs[dir];
    if (key === undefined) return;
    const present = new Set(filesIn(dir));
    const put: { id?: string; file: string; text: string }[] = [];
    for (const file of present) {
      const path = join(memoryDir(dir), file);
      const key = slot(dir, file);
      const held = manifest.files[key];
      const seen = stamp(path);
      if (held !== undefined && inStep.get(key) === seen) continue;
      const text = readFileSync(path, 'utf8');
      if (held === undefined) put.push({ file, text });
      else if (held.hash !== hashOf(text)) put.push({ id: held.id, file, text });
      else inStep.set(key, seen);
    }
    const del = Object.entries(manifest.files)
      .filter(([k]) => k.startsWith(`${dir}/`) && !present.has(k.slice(dir.length + 1)))
      .map(([, held]) => held.id);
    if (put.length > 0 || del.length > 0) {
      send({ type: 'host.memory_up', hostId, project: key, put, del });
    }
  }

  async function enrol(dir: string, cache?: Map<string, string[]>): Promise<void> {
    if (dir in manifest.dirs) return;
    manifest.dirs[dir] = await keyOfProjectDir(dir, cache);
    save();
  }

  return {
    /** The link is up: read every folder that holds memories, report what is new here, ask for what changed there. */
    async connected(): Promise<void> {
      const cache = new Map<string, string[]>();
      const folders = existsSync(projectsRoot) ? readdirSync(projectsRoot) : [];
      for (const dir of folders) if (filesIn(dir).length > 0) await enrol(dir, cache);
      for (const dir of Object.keys(manifest.dirs)) report(dir);
      send({ type: 'host.memory_sync', hostId, since: manifest.since });
    },

    /** The server's changes: written into the folders they belong in, and the position kept. */
    apply(event: MemoryChangesEvent): void {
      for (const change of event.entries) {
        for (const dir of dirsFor(change.scope)) applyTo(dir, change);
        if (change.from?.hostId === hostId) takeAck({ ...change, from: change.from });
      }
      flushIndexes();
      if (event.done && event.scope === undefined) manifest.since = event.seq;
      save();
    },

    /** A turn is starting in `folder`: its project's memories are asked for if this host holds none for it yet. */
    async prepare(folder: string): Promise<void> {
      const dir = encodeFolder(folder);
      if (dir in manifest.dirs) return;
      const key = await keyOfFolder(folder);
      manifest.dirs[dir] = key;
      save();
      for (const scope of new Set([key, ACCOUNT_MEMORY_SCOPE])) {
        send({ type: 'host.memory_sync', hostId, since: 0, scope });
      }
    },

    /** A turn in `folder` ended: whatever Claude Code wrote to its memories is reported. */
    afterTurn(folder: string): void {
      const dir = encodeFolder(folder);
      try {
        report(dir);
      } catch (err) {
        logger.error({ err, dir }, 'memory sync: could not read a project folder');
      }
    },
  };
}
export type MemorySync = ReturnType<typeof createMemorySync>;

/** A backend whose turns keep their project's memories in step: asked for before the first one, reported after each. */
export function withMemorySync(
  backend: SdkBackend,
  sync: Pick<MemorySync, 'prepare' | 'afterTurn'>,
  logger: Pick<Logger, 'error'>,
): SdkBackend {
  return {
    run(opts) {
      return (async function* () {
        await sync
          .prepare(opts.cwd)
          .catch((err: unknown) =>
            logger.error({ err }, 'memory sync: could not prepare a project'),
          );
        try {
          yield* backend.run(opts);
        } finally {
          sync.afterTurn(opts.cwd);
        }
      })();
    },
    async openChatSession(opts) {
      await sync
        .prepare(opts.cwd)
        .catch((err: unknown) => logger.error({ err }, 'memory sync: could not prepare a project'));
      const session = await backend.openChatSession(opts);
      // A turn in a project ending is when what Claude Code wrote there is read back.
      const subscribe = session.onEvent.bind(session);
      session.onEvent = (handler) =>
        subscribe((event) => {
          handler(event);
          if (event.type === 'idle' || event.type === 'exited') sync.afterTurn(opts.cwd);
        });
      return session;
    },
  };
}
