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
//
// What a restricted run (spec/08 § Outside content) writes, edits or deletes is
// withheld: it stays on this host and is never reported. The agent can write to
// any folder, and a file does not say who wrote it, so a restricted run is
// followed as a window: what differed from the synced copy before it began is
// noted, and whatever else differs by its end is taken as its doing.

import { createHash, randomUUID } from 'node:crypto';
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

/** A restricted run being followed. */
interface Restricted {
  /** Its chat's Claude project folder. */
  dir: string;
  /** A turn is running, so any folder may be written; between turns only its own is watched. */
  running: boolean;
  /** What already differed from the synced copy when it began: each file's hash, or `GONE`. */
  before: Record<string, string>;
}

/** Stands for the hash of a synced file that is no longer there. */
const GONE = '';

interface Manifest {
  /** The server's position this host has applied everything up to. */
  since: number;
  /** Claude project folders this host keeps memories in, with their project keys. */
  dirs: Record<string, string>;
  /** `<folder>/<file>` to the memory it is. */
  files: Record<string, Held>;
  /** Restricted runs not yet over, so a host restart does not lose track of one. */
  restricted: Record<string, Restricted>;
  /** Files (`<folder>/<file>`) a restricted run wrote, changed or deleted: never reported. */
  withheld: Record<string, true>;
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
  const empty: Manifest = { since: 0, dirs: {}, files: {}, restricted: {}, withheld: {} };
  if (!existsSync(path)) return empty;
  return { ...empty, ...(JSON.parse(readFileSync(path, 'utf8')) as Partial<Manifest>) };
}

export function createMemorySync(deps: MemorySyncDeps) {
  const { hostId, logger, projectsRoot, manifestPath, send } = deps;
  const manifest = loadManifest(manifestPath);
  /** Runs a previous host was following: theirs until each surviving process is taken over. */
  const carriedOver = Object.keys(manifest.restricted);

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
    let names: string[];
    try {
      names = readdirSync(memoryDir(dir));
    } catch {
      return [];
    }
    return names.filter(
      (name) =>
        isMemoryFileName(name) &&
        statSync(join(memoryDir(dir), name), { throwIfNoEntry: false })?.isFile() === true,
    );
  };

  /** Every file in a folder that is not as last synced, with its hash (`GONE` for one deleted). */
  function differing(dir: string): Map<string, string> {
    const out = new Map<string, string>();
    const present = new Set(filesIn(dir));
    for (const file of present) {
      const hash = hashOf(readFileSync(join(memoryDir(dir), file), 'utf8'));
      if (manifest.files[slot(dir, file)]?.hash !== hash) out.set(slot(dir, file), hash);
    }
    for (const key of Object.keys(manifest.files)) {
      if (key.startsWith(`${dir}/`) && !present.has(key.slice(dir.length + 1))) out.set(key, GONE);
    }
    return out;
  }

  /** Every Claude project folder, whether or not this host keeps memories in it yet. */
  const allDirs = (): string[] => [
    ...new Set([
      ...Object.keys(manifest.dirs),
      ...(existsSync(projectsRoot) ? readdirSync(projectsRoot) : []),
    ]),
  ];

  /** Withhold what the restricted runs being followed have changed so far. */
  function withholdRestricted(): void {
    const runs = Object.values(manifest.restricted);
    if (runs.length === 0) return;
    const found: string[] = [];
    for (const dir of allDirs()) {
      const watching = runs.filter((run) => run.running || run.dir === dir);
      if (watching.length === 0) continue;
      for (const [key, hash] of differing(dir)) {
        if (manifest.withheld[key] || watching.every((run) => run.before[key] === hash)) continue;
        manifest.withheld[key] = true;
        found.push(key);
      }
    }
    if (found.length === 0) return;
    save();
    logger.warn({ files: found }, 'memory sync: changed during a restricted run, so not reported');
  }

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
    delete manifest.withheld[slot(dir, change.file)];
    editIndex(dir, change.file, change.text);
  }

  function remove(dir: string, file: string): void {
    rmSync(join(memoryDir(dir), file), { force: true });
    delete manifest.files[slot(dir, file)];
    delete manifest.withheld[slot(dir, file)];
    editIndex(dir, file, null);
  }

  const refuseName = (file: string): void =>
    logger.error({ file }, 'memory sync: refused a memory whose file name is not one');

  /** One server memory into one folder, leaving anything this host changed since it last synced. */
  function applyTo(dir: string, change: MemoryChange): void {
    if (!isMemoryFileName(change.file)) return refuseName(change.file);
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
      // One a restricted run deleted here comes back with its next change.
      if (held === undefined || manifest.withheld[slot(dir, change.file)]) write(dir, change);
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
    for (const file of [change.file, sent]) if (!isMemoryFileName(file)) return refuseName(file);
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
    withholdRestricted();
    const present = new Set(filesIn(dir));
    const put: { id?: string; file: string; text: string }[] = [];
    for (const file of present) {
      const path = join(memoryDir(dir), file);
      const key = slot(dir, file);
      const held = manifest.files[key];
      const seen = stamp(path);
      // A withheld file is always read: whoever wrote it could have put its size and mtime back.
      if (held !== undefined && !manifest.withheld[key] && inStep.get(key) === seen) continue;
      const text = readFileSync(path, 'utf8');
      // Back to the synced text, so there is nothing left to withhold.
      if (held?.hash === hashOf(text)) {
        inStep.set(key, seen);
        delete manifest.withheld[key];
      } else if (manifest.withheld[key]) continue;
      else put.push({ ...(held === undefined ? {} : { id: held.id }), file, text });
    }
    // A withheld file that was never synced and is gone leaves its name free.
    for (const k of Object.keys(manifest.withheld)) {
      const gone = k.startsWith(`${dir}/`) && !present.has(k.slice(dir.length + 1));
      if (gone && manifest.files[k] === undefined) delete manifest.withheld[k];
    }
    const del = Object.entries(manifest.files)
      .filter(([k]) => k.startsWith(`${dir}/`) && !present.has(k.slice(dir.length + 1)))
      .filter(([k]) => !manifest.withheld[k])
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

  /** Withhold what was changed, then stop watching; folders that cannot be read stay watched. */
  function settle(stop: () => void): void {
    try {
      withholdRestricted();
    } catch (err) {
      logger.error({ err }, 'memory sync: could not read what a restricted run changed');
      return;
    }
    stop();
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

    /** A restricted turn is starting in `folder`: from here on, what changes is withheld. */
    restrict(run: string, folder: string): void {
      if (manifest.restricted[run]?.running) return;
      let before: Record<string, string> = {};
      try {
        withholdRestricted();
        const already = allDirs().flatMap((dir) => [...differing(dir)]);
        before = Object.fromEntries(already.filter(([key]) => !manifest.withheld[key]));
      } catch (err) {
        // With nothing noted, everything not yet synced counts as the run's.
        logger.error({ err }, 'memory sync: could not read the folders before a restricted turn');
      }
      manifest.restricted[run] = { dir: encodeFolder(folder), running: true, before };
      save();
    },

    /** The restricted turn ended. Its agent may still write (Claude Code saves memories late), so its own folder stays watched. */
    restrictedTurnEnded(run: string): void {
      const followed = manifest.restricted[run];
      if (!followed?.running) return;
      settle(() => {
        followed.running = false;
      });
    },

    /** The run is over: its process has gone, or an unrestricted message has begun. */
    release(run: string): void {
      if (manifest.restricted[run] === undefined) return;
      settle(() => {
        delete manifest.restricted[run];
      });
    },

    /** Every process a previous host left is taken over and followed anew, or gone. */
    resumed(): void {
      const left = carriedOver.splice(0);
      if (left.length === 0) return;
      settle(() => {
        for (const run of left) delete manifest.restricted[run];
      });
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

/** A backend whose restricted runs leave no memories behind: what one writes is withheld from the account. */
export function withRestrictedMemories(
  backend: SdkBackend,
  sync: Pick<MemorySync, 'restrict' | 'restrictedTurnEnded' | 'release'>,
): SdkBackend {
  return {
    run: (opts) => backend.run(opts),
    async openChatSession(opts) {
      const { restricted } = opts;
      if (restricted === undefined) return backend.openChatSession(opts);
      const run = randomUUID();
      const follow = (): void => (restricted() ? sync.restrict(run, opts.cwd) : sync.release(run));
      // A process taken over may be in the middle of a restricted turn.
      follow();
      const session = await backend.openChatSession(opts).catch((err: unknown) => {
        sync.release(run);
        throw err;
      });
      const send = session.send.bind(session);
      session.send = (message) => {
        follow();
        send(message);
      };
      const subscribe = session.onEvent.bind(session);
      session.onEvent = (handler) =>
        subscribe((event) => {
          // A turn the agent opens by itself is as restricted as the one before it.
          if (event.type === 'busy' || event.type === 'started') follow();
          else if (event.type === 'idle') sync.restrictedTurnEnded(run);
          else if (event.type === 'exited') sync.release(run);
          return handler(event);
        });
      return session;
    },
  };
}
