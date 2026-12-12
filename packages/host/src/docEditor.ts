import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { ulid } from 'ulid';
import type { DocExportFormat } from '@patch/wire';
import { BrowserNotInstalledError } from './browser.js';
import { FileOpRejection, resolveInChatFolder } from './chatFiles.js';
import { exportMarkdownToDocx, exportMarkdownToPdf, importDocx } from './docConvert.js';
import {
  applyFindReplace,
  countOccurrences,
  DocConflictError,
  readSidecar,
  recordVersion,
  sidecarPathFor,
  writeSidecar,
  type DocMode,
  type DocSidecarData,
  type DocSuggestion,
  type DocThread,
} from './docSidecar.js';
import { noteBlock } from './notes.js';
import { unifiedDiff } from './unifiedDiff.js';

/** Why a doc view/action was refused; `path_escape`/`not_found` come from the folder guard. */
type DocErrorCode =
  | 'chat_not_found'
  | 'path_escape'
  | 'not_found'
  | 'conflict'
  | 'internal'
  | 'invalid'
  | 'browser_missing';

class DocActionRejection extends Error {
  constructor(
    readonly code: DocErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DocActionRejection';
  }
}

type DocFailure = { ok: false; code: DocErrorCode; message: string };
export type DocResult<T> = { ok: true; value: T } | DocFailure;

function asDocFailure(err: unknown): DocFailure {
  if (err instanceof DocActionRejection) return { ok: false, code: err.code, message: err.message };
  if (err instanceof FileOpRejection) {
    const code = err.code === 'path_escape' || err.code === 'not_found' ? err.code : 'internal';
    return { ok: false, code, message: err.message };
  }
  if (err instanceof DocConflictError) return { ok: false, code: 'conflict', message: err.message };
  return { ok: false, code: 'internal', message: err instanceof Error ? err.message : String(err) };
}

function findOrThrow<T extends { id: string }>(list: T[], id: string, what: string): T {
  const found = list.find((x) => x.id === id);
  if (!found) throw new DocActionRejection('not_found', `no such ${what}: ${id}`);
  return found;
}

function pendingSuggestion(sidecar: DocSidecarData, id: string): DocSuggestion {
  const suggestion = findOrThrow(sidecar.suggestions, id, 'suggestion');
  if (suggestion.status !== 'pending') {
    throw new DocActionRejection('conflict', `suggestion ${id} is already ${suggestion.status}`);
  }
  return suggestion;
}

const isMarkdown = (rel: string): boolean => rel.toLowerCase().endsWith('.md');

import type { ChatPart } from './chat/context.js';

export type DocEditorHost = ChatPart<'files'>;

/**
 * The document editor (spec/14): a `.md` file's sidecar holds its mode,
 * suggestions, comment threads and versions. Also owns what is owed to the
 * agent's next turn — the user's edits and comments since it last looked.
 */
export class DocEditor {
  /** chat -> path -> the content on disk when this batch of saves started, so one diff covers the run. */
  private readonly pendingDiffs = new Map<string, Map<string, { before: string }>>();
  /** A user's comments/replies owed to the agent; its own never land here, they are already its tool calls. */
  private readonly pendingComments = new Map<
    string,
    Array<{ path: string; threadId: string; anchor: string; text: string }>
  >();

  constructor(private readonly host: DocEditorHost) {}

  /** Called by `ChatFiles.write` before it lands: notes the baseline, returns the after-write step. */
  beforeWrite(chatId: string, rel: string, abs: string): (content: string) => void {
    if (!isMarkdown(rel)) return () => {};
    let before = '';
    try {
      before = readFileSync(abs, 'utf8');
    } catch {
      // A new file has no prior content.
    }
    let owed = this.pendingDiffs.get(chatId);
    if (!owed) this.pendingDiffs.set(chatId, (owed = new Map()));
    if (!owed.has(rel)) owed.set(rel, { before });
    return (content) => {
      if (content !== before) this.recordVersion(abs, content, 'user');
    };
  }

  /** The agent's own direct edit is a version too, but only of a document already tracked here. */
  afterAgentEdit(abs: string): void {
    if (!isMarkdown(abs) || !existsSync(sidecarPathFor(abs))) return;
    try {
      this.recordVersion(abs, readFileSync(abs, 'utf8'), 'agent');
    } catch {
      // Deleted/moved between the write and this read — nothing to version.
    }
  }

  private recordVersion(abs: string, content: string, savedBy: 'user' | 'agent'): void {
    let sidecar: DocSidecarData;
    try {
      sidecar = readSidecar(abs);
    } catch (err) {
      this.host.logger.warn(
        { absPath: abs, err: (err as Error).message },
        'docSidecar: version not recorded — sidecar unreadable',
      );
      return;
    }
    recordVersion(sidecar, content, savedBy, this.host.now());
    writeSidecar(abs, sidecar);
  }

  /** Pull (and clear) every `.md` a surface saved since the agent last saw it, as one note per changed file. */
  consumeDiffs(chatId: string): string {
    const owed = this.pendingDiffs.get(chatId);
    if (!owed || owed.size === 0) return '';
    this.pendingDiffs.delete(chatId);
    const folder = this.host.files.folderOf(chatId);
    if (folder === undefined) return '';
    let out = '';
    for (const [relPath, { before }] of owed) {
      let after: string;
      try {
        after = readFileSync(join(folder, relPath), 'utf8');
      } catch {
        continue;
      }
      if (after === before) continue;
      out += documentEditedNote(relPath, unifiedDiff(relPath, before, after));
    }
    return out;
  }

  /** Pull (and clear) every comment/reply the user left since the agent last saw it, one note each. */
  consumeComments(chatId: string): string {
    const owed = this.pendingComments.get(chatId);
    if (!owed || owed.length === 0) return '';
    this.pendingComments.delete(chatId);
    return owed.map((c) => newCommentNote(c)).join('');
  }

  private queueComment(
    chatId: string,
    path: string,
    threadId: string,
    anchor: string,
    text: string,
  ) {
    const owed = this.pendingComments.get(chatId) ?? [];
    owed.push({ path, threadId, anchor, text });
    this.pendingComments.set(chatId, owed);
  }

  /** A chat-relative path to its absolute location; every doc operation needs a real file to read. */
  private resolve(chatId: string, relPath: string): string {
    const root = this.host.files.rootOf(chatId);
    if (root === undefined)
      throw new DocActionRejection('chat_not_found', `chat not found: ${chatId}`);
    const target = resolveInChatFolder(root, relPath);
    if (!existsSync(target) || !statSync(target).isFile()) {
      throw new DocActionRejection('not_found', `no such file: ${relPath}`);
    }
    return target;
  }

  private call<T>(chatId: string, relPath: string, fn: (target: string) => T): DocResult<T> {
    try {
      return { ok: true, value: fn(this.resolve(chatId, relPath)) };
    } catch (err) {
      return asDocFailure(err);
    }
  }

  /** Read the sidecar, let `fn` change it, write it back, and return what `fn` returns. */
  private edit<T>(
    chatId: string,
    relPath: string,
    fn: (sidecar: DocSidecarData, target: string) => T,
  ): DocResult<T> {
    return this.call(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const result = fn(sidecar, target);
      writeSidecar(target, sidecar);
      return result;
    });
  }

  view(chatId: string, relPath: string) {
    return this.call(chatId, relPath, readSidecar);
  }

  setMode(chatId: string, relPath: string, mode: DocMode) {
    return this.edit(chatId, relPath, (s) => {
      s.mode = mode;
      return s;
    });
  }

  acceptSuggestion(chatId: string, relPath: string, id: string) {
    return this.call(chatId, relPath, (target) => {
      const suggestion = pendingSuggestion(readSidecar(target), id);
      const next = applyFindReplace(
        readFileSync(target, 'utf8'),
        suggestion.find,
        suggestion.replace,
      );
      this.host.files.write(chatId, relPath, next);
      const sidecar = readSidecar(target);
      const landed = sidecar.suggestions.find((s) => s.id === id);
      if (landed) landed.status = 'accepted';
      writeSidecar(target, sidecar);
      return sidecar;
    });
  }

  rejectSuggestion(chatId: string, relPath: string, id: string) {
    return this.edit(chatId, relPath, (s) => {
      pendingSuggestion(s, id).status = 'rejected';
      return s;
    });
  }

  /**
   * Applies every pending suggestion it can, in creation order, against the
   * document as each prior one left it — one write (one version). One whose
   * `find` no longer uniquely matches stays pending rather than failing the batch.
   */
  acceptAllSuggestions(chatId: string, relPath: string) {
    return this.call(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      let content = readFileSync(target, 'utf8');
      let applied = 0;
      for (const s of sidecar.suggestions) {
        if (s.status !== 'pending') continue;
        try {
          content = applyFindReplace(content, s.find, s.replace);
          s.status = 'accepted';
          applied += 1;
        } catch (err) {
          if (!(err instanceof DocConflictError)) throw err;
        }
      }
      if (applied > 0) this.host.files.write(chatId, relPath, content);
      writeSidecar(target, sidecar);
      return readSidecar(target);
    });
  }

  rejectAllSuggestions(chatId: string, relPath: string) {
    return this.edit(chatId, relPath, (s) => {
      for (const suggestion of s.suggestions) {
        if (suggestion.status === 'pending') suggestion.status = 'rejected';
      }
      return s;
    });
  }

  /** The user opening a thread; owed to the agent's next turn. */
  addComment(chatId: string, relPath: string, anchor: string, text: string) {
    const result = this.edit(chatId, relPath, (s) => {
      s.threads.push({
        id: ulid(),
        anchor,
        resolved: false,
        comments: [{ id: ulid(), author: 'user', text, createdAt: this.host.now() }],
      });
      return s;
    });
    if (result.ok)
      this.queueComment(chatId, relPath, result.value.threads.at(-1)!.id, anchor, text);
    return result;
  }

  replyComment(chatId: string, relPath: string, threadId: string, text: string) {
    const result = this.edit(chatId, relPath, (s) => {
      findOrThrow(s.threads, threadId, 'thread').comments.push({
        id: ulid(),
        author: 'user',
        text,
        createdAt: this.host.now(),
      });
      return s;
    });
    if (result.ok) {
      const thread = findOrThrow(result.value.threads, threadId, 'thread');
      this.queueComment(chatId, relPath, threadId, thread.anchor, text);
    }
    return result;
  }

  resolveThread(chatId: string, relPath: string, threadId: string, resolved: boolean) {
    return this.edit(chatId, relPath, (s) => {
      findOrThrow(s.threads, threadId, 'thread').resolved = resolved;
      return s;
    });
  }

  restoreVersion(chatId: string, relPath: string, versionId: string) {
    return this.call(chatId, relPath, (target) => {
      const version = findOrThrow(readSidecar(target).versions, versionId, 'version');
      this.host.files.write(chatId, relPath, version.content);
      const after = readSidecar(target);
      // The write recorded the restored content as a plain version; stamp where it came from,
      // if one landed (restoring to what is already live writes nothing new).
      const pushed = after.versions.at(-1);
      if (pushed && pushed.content === version.content && pushed.restoredFrom === undefined) {
        pushed.restoredFrom = versionId;
        writeSidecar(target, after);
      }
      return after;
    });
  }

  /** `patch_doc_suggest`: the agent's tracked edit, only in Propose mode, and only for a `find` that currently matches once. */
  suggest(chatId: string, relPath: string, find: string, replace: string) {
    return this.edit(chatId, relPath, (s, target) => {
      if (s.mode !== 'propose') {
        throw new DocActionRejection(
          'conflict',
          `this document is in ${s.mode} mode, not propose — patch_doc_suggest is refused`,
        );
      }
      const count = countOccurrences(readFileSync(target, 'utf8'), find);
      if (count !== 1) {
        throw new DocActionRejection(
          'conflict',
          count === 0
            ? `"${find}" is not in the document`
            : `"${find}" matches ${count} places in the document — not unique`,
        );
      }
      const suggestion: DocSuggestion = {
        id: ulid(),
        find,
        replace,
        status: 'pending',
        createdAt: this.host.now(),
      };
      s.suggestions.push(suggestion);
      return suggestion;
    });
  }

  /** `patch_doc_comment`: the agent opening a thread, in every mode. Not queued: the agent knows what it said. */
  agentComment(chatId: string, relPath: string, anchor: string, text: string) {
    return this.edit(chatId, relPath, (s) => {
      const thread: DocThread = {
        id: ulid(),
        anchor,
        resolved: false,
        comments: [{ id: ulid(), author: 'agent', text, createdAt: this.host.now() }],
      };
      s.threads.push(thread);
      return thread;
    });
  }

  /** `patch_doc_reply`: the agent replying in an existing thread, in every mode. */
  agentReply(chatId: string, relPath: string, threadId: string, text: string) {
    return this.edit(chatId, relPath, (s) => {
      const thread = findOrThrow(s.threads, threadId, 'thread');
      thread.comments.push({ id: ulid(), author: 'agent', text, createdAt: this.host.now() });
      return thread;
    });
  }

  /**
   * Opening a `.docx`: convert it to the Markdown the editor opens, leaving the
   * original alone. An unchanged `.docx` is reused rather than reconverted, since
   * the `.md` may carry edits made since; a changed one reconverts through the
   * normal write, so the previous content stays as a version.
   */
  async convertDocx(
    chatId: string,
    relDocxPath: string,
  ): Promise<DocResult<{ mdPath: string; warnings: string[]; reused: boolean }>> {
    if (extname(relDocxPath).toLowerCase() !== '.docx') {
      return { ok: false, code: 'invalid', message: `not a .docx file: ${relDocxPath}` };
    }
    let docxAbsPath: string;
    try {
      docxAbsPath = this.resolve(chatId, relDocxPath);
    } catch (err) {
      return asDocFailure(err);
    }
    const relMdPath = relDocxPath.slice(0, -'.docx'.length) + '.md';
    const mdAbsPath = join(dirname(docxAbsPath), relMdPath.slice(relMdPath.lastIndexOf('/') + 1));
    const mtimeMs = statSync(docxAbsPath).mtimeMs;

    if (existsSync(mdAbsPath)) {
      const existing = readSidecar(mdAbsPath);
      if (existing.sourceDocx?.path === relDocxPath && existing.sourceDocx.mtimeMs === mtimeMs) {
        return {
          ok: true,
          value: { mdPath: relMdPath, warnings: existing.importWarnings ?? [], reused: true },
        };
      }
    }

    const imagesDir = join(dirname(mdAbsPath), `${basename(relMdPath, '.md')}.files`);
    let converted: { markdown: string; warnings: string[] };
    try {
      converted = await importDocx(docxAbsPath, imagesDir, dirname(mdAbsPath));
    } catch (err) {
      return {
        ok: false,
        code: 'internal',
        message: `docx conversion failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    this.host.files.write(chatId, relMdPath, converted.markdown);
    const sidecar = readSidecar(mdAbsPath);
    sidecar.sourceDocx = { path: relDocxPath, mtimeMs };
    sidecar.importWarnings = converted.warnings;
    writeSidecar(mdAbsPath, sidecar);
    return { ok: true, value: { mdPath: relMdPath, warnings: converted.warnings, reused: false } };
  }

  /**
   * Download / Save as, and `patch_doc_export`: writes the exported file beside
   * the `.md` through the normal change-announcing path, and returns its bytes.
   * `md` writes nothing; the document's own bytes are the export.
   */
  async exportDoc(
    chatId: string,
    relMdPath: string,
    format: DocExportFormat,
  ): Promise<DocResult<{ path: string; mimeType: string; buffer: Buffer; warnings: string[] }>> {
    if (extname(relMdPath).toLowerCase() !== '.md') {
      return { ok: false, code: 'invalid', message: `not a .md file: ${relMdPath}` };
    }
    let mdAbsPath: string;
    try {
      mdAbsPath = this.resolve(chatId, relMdPath);
    } catch (err) {
      return asDocFailure(err);
    }
    const content = readFileSync(mdAbsPath, 'utf8');
    const baseDir = dirname(mdAbsPath);
    const stem = relMdPath.slice(0, -'.md'.length);

    if (format === 'md') {
      return {
        ok: true,
        value: {
          path: relMdPath,
          mimeType: 'text/markdown',
          buffer: Buffer.from(content, 'utf8'),
          warnings: [],
        },
      };
    }
    const failed = (what: string, err: unknown): DocFailure => ({
      ok: false,
      code: 'internal',
      message: `${what} export failed: ${err instanceof Error ? err.message : String(err)}`,
    });
    let result: { buffer: Buffer; warnings: string[] };
    try {
      result =
        format === 'docx'
          ? await exportMarkdownToDocx(content, baseDir)
          : { buffer: await exportMarkdownToPdf(content, baseDir), warnings: [] };
    } catch (err) {
      if (err instanceof BrowserNotInstalledError) {
        return { ok: false, code: 'browser_missing', message: err.message };
      }
      return failed(format, err);
    }
    const path = `${stem}.${format}`;
    this.host.files.writeBinary(chatId, path, result.buffer);
    return {
      ok: true,
      value: {
        path,
        mimeType:
          format === 'docx'
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : 'application/pdf',
        buffer: result.buffer,
        warnings: result.warnings,
      },
    };
  }
}

/** The note that tells the agent the user edited a document: the unified diff. */
export function documentEditedNote(relPath: string, diff: string): string {
  return noteBlock(
    'Document edited',
    `The user edited ${relPath} since you last saw it. Diff:\n` + '```diff\n' + diff + '```',
  );
}

/** The note that tells the agent the user commented on a document, and how to reply. */
export function newCommentNote(c: {
  path: string;
  threadId: string;
  anchor: string;
  text: string;
}): string {
  return noteBlock(
    'New comment',
    `The user left a comment on ${c.path} (thread ${c.threadId}), anchored to: "${c.anchor}"\n` +
      `Comment: ${c.text}\n` +
      `Reply with patch_doc_reply({ path: ${JSON.stringify(c.path)}, threadId: ${JSON.stringify(c.threadId)}, text: ... }).`,
  );
}
