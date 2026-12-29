// The account's memories on this host (spec/02 § Memories).
//
// The server holds every memory and this host keeps a copy of them all in its
// manifest. From there they are written into two kinds of folder:
//
// - each chat's own, which its Claude process alone is told to use. What is
//   changed there by its process's own tool calls is that chat's doing, and is
//   all that is ever reported: another agent can write there too. A restricted
//   process (spec/08 § Outside content) has a folder no other process is given,
//   made afresh for it and never reported from.
// - `~/.claude/projects/<folder>/memory/`, for Claude Code run outside Patch.
//   Anything on the host can write there, so nothing is ever reported from it.
//
// A folder's record holds the hash of each file as last synced. A file that
// still matches is replaced or removed with the account's; one that differs was
// changed there and is left alone. Nothing runs on a timer.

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
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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
import type { SdkBackend, ToolCall } from './sdkBackend.js';

const INDEX_FILE = 'MEMORY.md';

interface Folder {
  /** The project whose memories it holds, beside the account's. */
  project: string;
  /** Each file as last synced: the memory it is and the hash of its text. */
  files: Record<string, { id: string; hash: string }>;
  /** Each file the chat's own process has named in a tool call, with its stamp before the call ran. */
  named?: Record<string, string>;
  /** A restricted process has had it, so what it holds is never reported. */
  restricted?: true;
}

interface Manifest {
  /** The server's position this host has applied everything up to. */
  since: number;
  memories: Record<string, MemoryChange>;
  /** By folder name under `~/.claude/projects`. */
  shared: Record<string, Folder>;
  /** By path. */
  chats: Record<string, Folder>;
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
const textAt = (path: string): string | null =>
  existsSync(path) ? readFileSync(path, 'utf8') : null;

/** Moves when the file is written. */
function stampOf(path: string): string {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat === undefined ? 'none' : `${stat.size}:${stat.mtimeMs}`;
}

/** The memory files of `dir` a tool call names. */
function namedBy({ tool_input: input, cwd }: ToolCall, dir: string): string[] {
  const path = (input as { file_path?: unknown } | null)?.file_path;
  if (typeof path === 'string' && dirname(path) === dir) return [basename(path)];
  const text = JSON.stringify(input) ?? '';
  const spelt = [dir, dir.replace(homedir(), '~'), dir.replace(homedir(), '$HOME')];
  const here = cwd === dir || spelt.some((s) => text.includes(JSON.stringify(s).slice(1, -1)));
  return here ? (text.match(/[^\s/\\"'`;|&<>()]+\.md/g) ?? []).filter(isMemoryFileName) : [];
}

const memoryFilesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && isMemoryFileName(entry.name))
        .map((entry) => entry.name)
    : [];

function loadManifest(path: string): Manifest {
  const empty: Manifest = { since: 0, memories: {}, shared: {}, chats: {} };
  const text = textAt(path);
  if (text === null) return empty;
  const kept = JSON.parse(text) as Manifest;
  // One written before the host kept the memories themselves: they are all asked for again.
  return 'memories' in kept ? kept : empty;
}

export function createMemorySync(deps: MemorySyncDeps) {
  const { hostId, logger, projectsRoot, manifestPath, send } = deps;
  const manifest = loadManifest(manifestPath);

  const save = (): void => {
    const tmp = `${manifestPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(manifest), 'utf8');
    renameSync(tmp, manifestPath);
  };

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
      const path = join(dir, INDEX_FILE);
      const lines = (textAt(path) ?? '').split('\n');
      const fileOn = (line: string): string | undefined => /\(([^()]+\.md)\)/.exec(line)?.[1];
      const listed = new Set(lines.map(fileOn));
      const kept = lines.filter((line) => edits.get(fileOn(line) ?? '') !== null);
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

  function remove(dir: string, folder: Folder, file: string): void {
    rmSync(join(dir, file), { force: true });
    delete folder.files[file];
    delete folder.named?.[file];
    editIndex(dir, file, null);
  }

  /** One memory into one folder, leaving anything changed there since it last synced. */
  function place(dir: string, folder: Folder, memory: MemoryChange): void {
    const { id, file, text } = memory;
    if (memory.deleted) {
      const was = Object.entries(folder.files).find(([, held]) => held.id === id);
      if (was === undefined) return;
      const local = textAt(join(dir, was[0]));
      if (local === null || hashOf(local) === was[1].hash) remove(dir, folder, was[0]);
      else delete folder.files[was[0]];
      return;
    }
    if (memory.scope !== ACCOUNT_MEMORY_SCOPE && memory.scope !== folder.project) return;
    const held = folder.files[file];
    const local = textAt(join(dir, file));
    const untouched =
      local === null
        ? held?.hash !== hashOf(text)
        : local === text || (held?.id === id && held.hash === hashOf(local));
    if (!untouched) return;
    folder.files[file] = { id, hash: hashOf(text) };
    delete folder.named?.[file];
    if (local === text) return;
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${file}.tmp.${process.pid}`);
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, join(dir, file));
    editIndex(dir, file, text);
  }

  function placeAll(dir: string, folder: Folder): void {
    for (const memory of Object.values(manifest.memories)) place(dir, folder, memory);
    flushIndexes();
  }

  const sharedDir = (name: string): string => join(projectsRoot, name, 'memory');

  function share(name: string, project: string): void {
    if (name in manifest.shared) return;
    placeAll(sharedDir(name), (manifest.shared[name] = { project, files: {} }));
  }

  /** By chat folder, the size and mtime of each file last read as synced: it is not read again until they move. */
  const inStep = new Map<string, Map<string, string>>();

  function discard(dir: string): void {
    rmSync(dir, { recursive: true, force: true });
    inStep.delete(dir);
  }

  /** A chat's folder, with the account's memories and nothing else in it. */
  function makeAfresh(dir: string, folder: Folder): void {
    discard(dir);
    mkdirSync(dir, { recursive: true });
    placeAll(dir, (manifest.chats[dir] = folder));
    save();
  }

  /** The server kept a file this host sent under another name, which the chat that wrote it takes. */
  function takeName(from: NonNullable<MemoryChange['from']>, { id, text }: MemoryChange): void {
    for (const [dir, chat] of Object.entries(manifest.chats)) {
      const held = chat.files[from.file];
      if (chat.project !== from.project || (held !== undefined && held.id !== id)) continue;
      if (textAt(join(dir, from.file)) === text) remove(dir, chat, from.file);
    }
  }

  /** Whether the chat's own process changed the file. */
  function changedBy(chat: Folder, dir: string, file: string): boolean {
    const before = chat.named?.[file];
    return before !== undefined && before !== stampOf(join(dir, file));
  }

  /** The chat's process is about to run a tool. */
  function called(dir: string, call: ToolCall): void {
    const chat = manifest.chats[dir];
    if (chat === undefined || chat.restricted) return;
    const files = namedBy(call, dir).filter((file) => !changedBy(chat, dir, file));
    if (files.length === 0) return;
    for (const file of files) (chat.named ??= {})[file] = stampOf(join(dir, file));
    save();
  }

  const leftOut = (dir: string, file: string): void =>
    logger.warn({ dir, file }, 'memory sync: not taken, as no call of the chat’s own changed it');

  /**
   * Report what a chat changed in its folder; whether there was anything. It counts as changed until
   * the server answers, so what is lost with the link is sent again.
   */
  function collect(dir: string): boolean {
    const chat = manifest.chats[dir];
    if (chat === undefined || chat.restricted || !existsSync(dir)) return false;
    const present = memoryFilesIn(dir);
    const known = inStep.get(dir) ?? new Map<string, string>();
    inStep.set(dir, known);
    const put = present.flatMap((file) => {
      const path = join(dir, file);
      const stamp = stampOf(path);
      const held = chat.files[file];
      const own = changedBy(chat, dir, file);
      if (!own && known.get(file) === stamp) return [];
      const text = readFileSync(path, 'utf8');
      if (held?.hash === hashOf(text) || !own) {
        known.set(file, stamp);
        if (held?.hash !== hashOf(text)) leftOut(dir, file);
        delete chat.named?.[file];
        return [];
      }
      return [{ ...(held === undefined ? {} : { id: held.id }), file, text }];
    });
    const del = Object.entries(chat.files)
      .filter(([file]) => !present.includes(file) && changedBy(chat, dir, file))
      .map(([, held]) => held.id);
    // What a call only read is not the chat's if it changes later.
    for (const file of Object.keys(chat.named ?? {})) {
      if (!changedBy(chat, dir, file)) delete chat.named![file];
    }
    if (put.length === 0 && del.length === 0) return false;
    send({ type: 'host.memory_up', hostId, project: chat.project, put, del });
    return true;
  }

  return {
    /** The link is up: report what chats changed while it was down, and ask for what changed there. */
    async connected(): Promise<void> {
      const cache = new Map<string, string[]>();
      for (const name of existsSync(projectsRoot) ? readdirSync(projectsRoot) : []) {
        if (name in manifest.shared || memoryFilesIn(sharedDir(name)).length === 0) continue;
        share(name, await keyOfProjectDir(name, cache));
      }
      for (const dir of Object.keys(manifest.chats)) {
        if (existsSync(dir)) collect(dir);
        else delete manifest.chats[dir];
      }
      save();
      send({ type: 'host.memory_sync', hostId, since: manifest.since });
    },

    /** The server's changes: kept, and written into the folders they belong in. */
    apply(event: MemoryChangesEvent): void {
      for (const { from, ...memory } of event.entries) {
        const unsafe = [memory.file, from?.file ?? memory.file].find((f) => !isMemoryFileName(f));
        if (unsafe !== undefined) {
          logger.error(
            { file: unsafe },
            'memory sync: refused a memory whose file name is not one',
          );
          continue;
        }
        if ((manifest.memories[memory.id]?.rev ?? 0) > memory.rev) continue;
        if (memory.deleted) delete manifest.memories[memory.id];
        else manifest.memories[memory.id] = memory;
        if (from?.hostId === hostId && from.file !== memory.file) takeName(from, memory);
        for (const [name, folder] of Object.entries(manifest.shared)) {
          place(sharedDir(name), folder, memory);
        }
        for (const [dir, chat] of Object.entries(manifest.chats)) {
          if (existsSync(dir)) place(dir, chat, memory);
        }
      }
      flushIndexes();
      if (event.done) manifest.since = event.seq;
      save();
    },

    /** A process is about to start for a chat in `cwd`: its folder is ready first. */
    async open(dir: string, cwd: string, restricted: boolean): Promise<void> {
      const project = await keyOfFolder(cwd);
      share(encodeFolder(cwd), project);
      const left = manifest.chats[dir];
      if (restricted) makeAfresh(dir, { project, files: {}, restricted });
      // One left holding changes the server has not answered is carried on with.
      else if (left?.project !== project || left.restricted || !existsSync(dir)) {
        makeAfresh(dir, { project, files: {} });
      }
    },

    called,

    collect,

    /** The process has gone, and the folder with it unless it holds changes the server has not answered. */
    close(dir: string): void {
      if (manifest.chats[dir] === undefined || collect(dir)) return;
      discard(dir);
      delete manifest.chats[dir];
      save();
    },
  };
}
export type MemorySync = ReturnType<typeof createMemorySync>;

/** A backend whose chats each remember in a folder of their own, kept in step with the account's memories. */
export function withMemorySync(
  backend: SdkBackend,
  sync: Pick<MemorySync, 'open' | 'called' | 'collect' | 'close'>,
  logger: Pick<Logger, 'error'>,
): SdkBackend {
  return {
    run: (opts) => backend.run(opts),
    async openChatSession(opts) {
      const { memory } = opts;
      if (memory === undefined) return backend.openChatSession(opts);
      const { dir, restricted } = memory;
      const failed = (err: unknown): void =>
        logger.error({ err, dir }, 'memory sync: a chat and the account are out of step');
      const attempt = (step: (dir: string) => unknown): void => {
        try {
          step(dir);
        } catch (err) {
          failed(err);
        }
      };
      // A process taken over is already working in its folder.
      if (!opts.durableTurn?.attach) await sync.open(dir, opts.cwd, restricted).catch(failed);
      const called = (call: ToolCall): void => attempt(() => sync.called(dir, call));
      const session = await backend.openChatSession({ ...opts, memory: { ...memory, called } });
      const subscribe = session.onEvent.bind(session);
      session.onEvent = (handler) =>
        subscribe((event) => {
          if (event.type === 'idle') attempt(sync.collect);
          else if (event.type === 'exited') attempt(sync.close);
          return handler(event);
        });
      return session;
    },
  };
}
