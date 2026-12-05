import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve as pathResolve, sep } from 'node:path';
import type { Logger } from 'pino';
import { OUT_OF_BAND_SEQ } from '@patch/wire';
import { writeFileAtomicSync } from './atomicWrite.js';
import type { ChatEventsPort } from './chat/events.js';
import type { ChatStateMap } from './chatState.js';
import { invalidateFilesRecursiveCache } from './files-recursive.js';
import { invalidateGitDirtyCache } from './git-dirty.js';
import { escapesFolder } from './pathEscape.js';

/**
 * Why a file-browser create / rename / delete was refused (spec/03 § Files —
 * `patch.file_op.response`). Every one of these reaches the user as itself;
 * none of them is recoverable by guessing at what was meant.
 */
export type FileOpCode =
  | 'chat_not_found'
  | 'path_escape'
  | 'not_found'
  | 'exists'
  | 'not_empty'
  | 'missing_target'
  | 'internal';

export type FileOpOutcome =
  | { ok: true; path: string }
  | { ok: false; code: FileOpCode; message: string };

export class FileOpRejection extends Error {
  constructor(
    readonly code: FileOpCode,
    message: string,
  ) {
    super(message);
    this.name = 'FileOpRejection';
  }
}

function asFileOpRejection(err: unknown): { code: FileOpCode; message: string } {
  if (err instanceof FileOpRejection) return { code: err.code, message: err.message };
  // Anything else came off node:fs. Map the codes that are really the user's
  // answer, and sanitise the rest — an errno string carries the absolute host
  // path, which is not the surface's to know.
  const errno = (err as NodeJS.ErrnoException).code;
  if (errno === 'ENOENT') return { code: 'not_found', message: 'no such file or directory' };
  if (errno === 'EEXIST') return { code: 'exists', message: 'already exists' };
  if (errno === 'ENOTEMPTY') return { code: 'not_empty', message: 'directory is not empty' };
  return { code: 'internal', message: 'operation failed on disk' };
}

/**
 * Does `target` (already lexically inside `root`) reach outside it through a
 * symlink? Looks at the nearest part of the path that exists — the file itself,
 * else its closest existing ancestor — and checks where that REALLY lives. A
 * symlink that dangles counts as an escape: writing through it would create its
 * target, wherever that is.
 */
function escapesViaSymlink(root: string, target: string): boolean {
  let probe = target;
  while (probe !== root && probe.startsWith(root + sep)) {
    try {
      lstatSync(probe);
    } catch {
      probe = dirname(probe);
      continue;
    }
    let real: string;
    try {
      real = realpathSync(probe);
    } catch {
      return true;
    }
    return real !== root && !real.startsWith(root + sep);
  }
  return false;
}

/** A chat-folder-relative path as an absolute one strictly inside `root`; the folder itself is never a target. */
function lexicalTarget(root: string, rel: string): string {
  if (rel.startsWith('/')) {
    throw new FileOpRejection('path_escape', 'path must be relative to the chat folder');
  }
  const target = pathResolve(join(root, rel));
  if (target === root || !target.startsWith(root + sep)) {
    throw new FileOpRejection('path_escape', 'path escapes chat folder');
  }
  return target;
}

/**
 * For delete/rename, which act on what is already there (a symlink itself
 * included): a path whose nearest existing ancestor directory is a symlink out
 * of the folder is an escape that lexical resolution alone cannot see.
 */
export function resolveInChatFolder(root: string, rel: string): string {
  const target = lexicalTarget(root, rel);
  let probe = dirname(target);
  while (probe !== root && probe.startsWith(root + sep) && !existsSync(probe)) {
    probe = dirname(probe);
  }
  const realProbe = realpathSync(probe);
  if (realProbe !== root && !realProbe.startsWith(root + sep)) {
    throw new FileOpRejection('path_escape', 'path escapes chat folder');
  }
  return target;
}

/** For a write, which follows a symlink at the target itself, so that too must stay inside. */
function resolveWritable(root: string, rel: string): string {
  const target = lexicalTarget(root, rel);
  if (escapesViaSymlink(root, target)) {
    throw new FileOpRejection('path_escape', 'path escapes chat folder');
  }
  return target;
}

/** The directory a new path will land in must already exist — see `not_found`. */
function requireExistingParent(target: string, rel: string): void {
  const parent = dirname(target);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    throw new FileOpRejection(
      'not_found',
      `no such directory: ${dirname(rel) === '.' ? '/' : dirname(rel)}`,
    );
  }
}

/**
 * The four operations. Nothing here overwrites and nothing recurses: `create`
 * and `rename` refuse an occupied destination, and `delete` refuses a
 * directory with anything in it.
 */
function runFileOp(args: {
  op: 'create' | 'create_dir' | 'delete' | 'rename';
  root: string;
  target: string;
  rel: string;
  to?: string | undefined;
}): string {
  const { op, root, target, rel } = args;
  if (op === 'create') {
    requireExistingParent(target, rel);
    // `wx` is the race-free form of "only if it is not already there" — an
    // existsSync check leaves a window in which the file appears between the
    // look and the write, and the write would then blank it.
    writeFileSync(target, '', { encoding: 'utf8', mode: 0o644, flag: 'wx' });
    return rel;
  }
  if (op === 'create_dir') {
    requireExistingParent(target, rel);
    // Deliberately not recursive: a mistyped intermediate directory would
    // otherwise be created silently and the real one never made.
    mkdirSync(target);
    return rel;
  }
  if (op === 'delete') {
    const stat = lstatSync(target);
    if (stat.isDirectory()) {
      if (readdirSync(target).length > 0) {
        throw new FileOpRejection(
          'not_empty',
          `directory is not empty: ${rel} — delete its contents first`,
        );
      }
      rmdirSync(target);
      return rel;
    }
    unlinkSync(target);
    return rel;
  }
  const to = args.to;
  if (to === undefined) {
    throw new FileOpRejection('missing_target', 'rename needs a destination');
  }
  const dest = resolveInChatFolder(root, to);
  if (dest === target) return rel;
  const stat = lstatSync(target);
  requireExistingParent(dest, to);
  if (existsSync(dest)) {
    throw new FileOpRejection('exists', `already exists: ${to}`);
  }
  if (stat.isDirectory()) {
    renameSync(target, dest);
    return to;
  }
  // For a file, link+unlink rather than rename: POSIX `rename()` replaces an
  // existing destination file silently, so the existsSync above would be the
  // only thing standing between a rename and someone else's file. `link()`
  // fails with EEXIST instead, which closes that window.
  linkSync(target, dest);
  unlinkSync(target);
  return to;
}

const FILE_EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);

/** The absolute path a file-editing tool call is about, read off its args. */
function editToolFilePath(tool: string, args: Record<string, unknown>): string | null {
  if (tool === 'Edit' || tool === 'Write') {
    return typeof args['file_path'] === 'string' ? (args['file_path'] as string) : null;
  }
  if (tool === 'NotebookEdit') {
    return typeof args['notebook_path'] === 'string' ? (args['notebook_path'] as string) : null;
  }
  return null;
}

export interface ChatFilesHost {
  readonly chatState: ChatStateMap;
  readonly events: ChatEventsPort;
  readonly logger: Logger;
  /**
   * Called with what a write is about to retire (before it lands); the returned
   * function is called with the new content once the write has landed.
   */
  beforeWrite(chatId: string, rel: string, abs: string): (content: string) => void;
  /** The agent's own tool call changed `abs` on disk. */
  afterAgentEdit(abs: string): void;
}

/** Everything that touches files inside a chat's folder, and tells the surfaces watching it. */
export class ChatFiles {
  /** Edit tool calls seen at `tool_use`, keyed `chatId:callId`, so the matching result can name the path. */
  private readonly pendingEdits = new Map<string, string>();

  constructor(private readonly host: ChatFilesHost) {}

  folderOf(chatId: string): string | undefined {
    return this.host.chatState.get(chatId)?.folder;
  }

  rootOf(chatId: string): string | undefined {
    const folder = this.folderOf(chatId);
    return folder === undefined ? undefined : realpathSync(pathResolve(folder));
  }

  /** The file-listing caches (git-dirty, recursive index) hold an answer briefly; drop it once a write is known. */
  private invalidateCaches(root: string): void {
    invalidateGitDirtyCache(root);
    invalidateFilesRecursiveCache(root);
  }

  private fileChanged(chatId: string, path: string): void {
    this.host.events.emit({ type: 'patch.file_changed', chatId, path });
  }

  /** `absPath` relative to the chat's own folder, or null when it is not inside it (a surface has nothing to match it against). */
  relativeTo(chatId: string, absPath: string): string | null {
    const folder = this.folderOf(chatId);
    if (folder === undefined) return null;
    try {
      const root = realpathSync(pathResolve(folder));
      const rel = relative(root, pathResolve(absPath));
      if (rel === '' || escapesFolder(rel) || pathResolve(root, rel) !== pathResolve(absPath)) {
        return null;
      }
      return rel;
    } catch {
      return null;
    }
  }

  /** A host-level save (spec/03 § Host files) went through no chat: every chat whose folder holds the file hears of it. */
  noteHostFileWritten(absPath: string): void {
    for (const { chatId } of this.host.chatState.list()) {
      const rel = this.relativeTo(chatId, absPath);
      if (rel === null) continue;
      this.invalidateCaches(this.rootOf(chatId)!);
      this.fileChanged(chatId, rel);
    }
  }

  /** `tool_use` of an Edit/Write/NotebookEdit: remember which path it is about. */
  noteEditToolUse(
    chatId: string,
    tool: string,
    callId: string,
    args: Record<string, unknown>,
  ): void {
    const filePath = FILE_EDIT_TOOLS.has(tool) ? editToolFilePath(tool, args) : null;
    const rel = filePath ? this.relativeTo(chatId, filePath) : null;
    if (rel !== null) this.pendingEdits.set(`${chatId}:${callId}`, rel);
  }

  /** The matching result: a successful edit changed the file on disk, whichever side wrote it. */
  noteEditToolResult(chatId: string, tool: string, callId: string, isError: boolean): void {
    const key = `${chatId}:${callId}`;
    const rel = this.pendingEdits.get(key);
    this.pendingEdits.delete(key);
    if (isError) return;
    if (rel !== undefined) this.fileChanged(chatId, rel);
    if (!FILE_EDIT_TOOLS.has(tool)) return;
    const root = this.rootOf(chatId);
    if (root === undefined) return;
    this.invalidateCaches(root);
    if (rel !== undefined) this.host.afterAgentEdit(join(root, rel));
  }

  /** An unknown chat has no seq stream, so its error is out of band. */
  private rejectWrite(chatId: string, message: string): void {
    const known = this.host.chatState.has(chatId);
    this.host.events.emit({
      type: 'chat.error',
      chatId,
      error: { code: known ? 'file_write_rejected' : 'chat_not_found', message },
      seq: known ? this.host.events.nextSeq(chatId) : OUT_OF_BAND_SEQ,
    });
  }

  /**
   * A surface's `file.write` (editor save), accepted whatever the chat is doing:
   * the write is atomic, so a concurrent reader never sees a torn file. Refusals
   * are a `chat.error`, never a silent no-op.
   */
  write(chatId: string, relPath: string, content: string): void {
    const root = this.rootOf(chatId);
    if (root === undefined) {
      this.host.logger.warn({ chatId }, 'file.write: unknown chat');
      return this.rejectWrite(chatId, `chat not found: ${chatId}`);
    }
    let target: string;
    try {
      target = resolveWritable(root, relPath);
    } catch (err) {
      this.host.logger.warn({ chatId, path: relPath }, 'file.write: path rejected');
      return this.rejectWrite(chatId, (err as Error).message);
    }
    const landed = this.host.beforeWrite(chatId, relPath, target);
    try {
      writeFileAtomicSync(target, content);
      this.invalidateCaches(root);
      this.host.logger.info(
        { chatId, path: relPath, bytes: content.length },
        'file.write: committed',
      );
      this.fileChanged(chatId, relPath);
      landed(content);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.rejectWrite(chatId, message);
      this.host.logger.error(
        { chatId, path: relPath, err: message },
        'file.write: disk write failed',
      );
    }
  }

  /** Bytes written beside a document (an export), announced like any other write. */
  writeBinary(chatId: string, relPath: string, data: Buffer): void {
    const root = this.rootOf(chatId)!;
    writeFileAtomicSync(join(root, relPath), data);
    this.invalidateCaches(root);
    this.fileChanged(chatId, relPath);
  }

  /**
   * The file browser's create / rename / delete (spec/03 § Files), which share
   * one root and one escape guard. Returns the outcome for the caller to answer
   * with: every refusal is a typed code, never a no-op.
   */
  fileOp(args: {
    chatId: string;
    op: 'create' | 'create_dir' | 'delete' | 'rename';
    path: string;
    to?: string | undefined;
  }): FileOpOutcome {
    const root = this.rootOf(args.chatId);
    if (root === undefined) {
      this.host.logger.warn({ chatId: args.chatId }, 'file_op: unknown chat');
      return { ok: false, code: 'chat_not_found', message: `chat not found: ${args.chatId}` };
    }
    try {
      const target = resolveInChatFolder(root, args.path);
      const landed = runFileOp({ op: args.op, root, target, rel: args.path, to: args.to });
      this.invalidateCaches(root);
      this.host.logger.info(
        { chatId: args.chatId, op: args.op, path: args.path, to: args.to },
        'file_op: committed',
      );
      // A create/rename/delete changes the tree, so every watching surface's listing is stale too.
      this.fileChanged(args.chatId, landed);
      return { ok: true, path: landed };
    } catch (err) {
      const rejection = asFileOpRejection(err);
      this.host.logger.warn(
        {
          chatId: args.chatId,
          op: args.op,
          path: args.path,
          to: args.to,
          code: rejection.code,
          err: rejection.message,
        },
        'file_op: refused',
      );
      return { ok: false, code: rejection.code, message: rejection.message };
    }
  }
}
