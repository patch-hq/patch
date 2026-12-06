import { execFileSync } from 'node:child_process';
import { Daemon } from '../chatRunner.js';
import { AttachmentChatNotFoundError } from '../chatAttachments.js';
import { gitDirtyPaths } from '../git-dirty.js';
import { isInsideGitWorkTree } from '../git-presence.js';
import { listFilesRecursive } from '../files-recursive.js';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { InvalidSecretKeyError, type SecretsStore } from '../secrets.js';

/** Transcribes an uploaded voice-note clip; every failure is a typed error. */
/** Stores an uploaded attachment under the chat's dir; an unknown chat or write failure is a typed error. */
export function handleAttachmentStore(
  event: import('@patch/wire').PatchAttachmentStoreRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
  logger: Logger,
): void {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(event.dataBase64, 'base64');
    /* v8 ignore start -- Node's Buffer.from(str, 'base64') never throws for
     * garbage/malformed base64 CONTENT (verified empirically: it just decodes
     * whatever bytes it can) — it only throws when the argument isn't a
     * string at all, which `dataBase64: string` (wire-schema-enforced at the
     * real ingress) rules out. Same defensive-catch pattern already accepted
     * elsewhere in this package (see audio/token-verifier.ts's analogous
     * base64url catch). Kept as a NO FALLBACK safety net, not gamed away. */
  } catch (err) {
    sender({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'invalid_data', message: `bad base64 data: ${(err as Error).message}` },
    });
    return;
  }
  /* v8 ignore stop */
  if (bytes.byteLength === 0) {
    sender({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'invalid_data', message: 'empty attachment' },
    });
    return;
  }
  try {
    const { path } = daemon.attachments.store({
      chatId: event.chatId,
      id: event.id,
      name: event.name,
      mimeType: event.mimeType,
      kind: event.kind,
      bytes,
    });
    sender({ type: 'patch.attachment.store_response', requestId: event.requestId, ok: true, path });
  } catch (err) {
    const code = err instanceof AttachmentChatNotFoundError ? 'chat_not_found' : 'internal';
    logger.warn(
      { err: (err as Error).message, chatId: event.chatId, id: event.id, code },
      'patch.attachment.store_request: store failed',
    );
    sender({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code, message: (err as Error).message },
    });
  }
}

/** Frees a composer-draft attachment; a missing file is fine, an unknown chat or write failure is a typed error. */
export function handleAttachmentDelete(
  event: import('@patch/wire').PatchAttachmentDeleteRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
  logger: Logger,
): void {
  try {
    daemon.attachments.remove({ chatId: event.chatId, id: event.id, name: event.name });
    sender({ type: 'patch.attachment.delete_response', requestId: event.requestId, ok: true });
  } catch (err) {
    const code = err instanceof AttachmentChatNotFoundError ? 'chat_not_found' : 'internal';
    logger.warn(
      { err: (err as Error).message, chatId: event.chatId, id: event.id, code },
      'patch.attachment.delete_request: delete failed',
    );
    sender({
      type: 'patch.attachment.delete_response',
      requestId: event.requestId,
      ok: false,
      error: { code, message: (err as Error).message },
    });
  }
}

/** Applies a surface secret write, acks the peer and publishes `secrets.updated`; bad key is `invalid_key`, absent delete `not_found`, fs error `internal`. */
export function handleSecretsMutation(
  event:
    | import('@patch/wire').PatchSecretsSetRequestEvent
    | import('@patch/wire').PatchSecretsDeleteRequestEvent,
  store: SecretsStore,
  sender: (e: WireEvent) => void,
  logger: Logger,
): void {
  try {
    if (event.type === 'patch.secrets.set_request') {
      store.set(event.key, event.value);
    } else {
      const removed = store.delete(event.key);
      if (!removed) {
        sender({
          type: 'patch.secrets.response',
          requestId: event.requestId,
          ok: false,
          error: { code: 'not_found', message: `secret not found: ${event.key}` },
        });
        return;
      }
    }
    sender({ type: 'patch.secrets.response', requestId: event.requestId, ok: true });
    sender({ type: 'secrets.updated', secrets: store.list() });
  } catch (err) {
    if (err instanceof InvalidSecretKeyError) {
      sender({
        type: 'patch.secrets.response',
        requestId: event.requestId,
        ok: false,
        error: { code: 'invalid_key', message: err.message },
      });
      return;
    }
    logger.warn(
      { err: (err as Error).message, key: event.key },
      `${event.type}: secret write failed`,
    );
    sender({
      type: 'patch.secrets.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'internal', message: (err as Error).message },
    });
  }
}

export async function handleFilesRequest(
  event: import('@patch/wire').PatchFilesRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
  logger: Logger,
): Promise<void> {
  const { readdirSync, statSync, readFileSync } = await import('node:fs');
  const { resolve: pathResolve, join, sep, relative } = await import('node:path');
  const state = daemon.chatState.get(event.chatId);
  if (!state) {
    sender({
      type: 'patch.files.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'chat_not_found', message: `chat not found: ${event.chatId}` },
    });
    return;
  }
  const root = pathResolve(state.folder);
  const rel = (event.path ?? '').replace(/^\/+/, '');
  const target = pathResolve(join(root, rel));
  if (target !== root && !target.startsWith(root + sep)) {
    sender({
      type: 'patch.files.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'path_escape', message: 'path escapes chat folder' },
    });
    return;
  }

  // Group 20 fix #5: file content fetch.
  if (event.content === true) {
    // ref `head` returns the git HEAD blob; no HEAD baseline is rejected as `no_head_baseline`, never an empty string.
    if (event.ref === 'head') {
      let hasHead = false;
      try {
        if (!isInsideGitWorkTree(root)) throw new Error('not a work tree');
        execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
          cwd: root,
          stdio: ['ignore', 'ignore', 'ignore'],
        });
        hasHead = true;
      } catch {
        hasHead = false;
      }
      if (!hasHead) {
        sender({
          type: 'patch.files.response',
          requestId: event.requestId,
          ok: false,
          error: {
            code: 'no_head_baseline',
            message: 'chat folder is not a git work-tree with a HEAD commit',
          },
        });
        return;
      }
      let head = '';
      try {
        head = execFileSync('git', ['show', `HEAD:./${rel}`], {
          cwd: root,
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        });
      } catch {
        // Untracked or not in HEAD: an empty baseline is the truth.
        head = '';
      }
      sender({
        type: 'patch.files.response',
        requestId: event.requestId,
        ok: true,
        path: rel,
        content: head,
        size: Buffer.byteLength(head, 'utf8'),
      });
      return;
    }
    try {
      const stat = statSync(target);
      if (!stat.isFile()) {
        // A directory is `not_a_file`.
        sender({
          type: 'patch.files.response',
          requestId: event.requestId,
          ok: false,
          error: { code: 'not_a_file', message: 'path is a directory, not a file' },
        });
        return;
      }
      // `encoding: 'base64'` reads raw bytes.
      const content =
        event.encoding === 'base64'
          ? readFileSync(target).toString('base64')
          : readFileSync(target, 'utf8');
      sender({
        type: 'patch.files.response',
        requestId: event.requestId,
        ok: true,
        path: rel,
        content,
        size: stat.size,
      });
      return;
    } catch (err) {
      // A missing path is `not_found`, naming only the chat-relative path.
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        sender({
          type: 'patch.files.response',
          requestId: event.requestId,
          ok: false,
          error: { code: 'not_found', message: `no such file: ${rel}` },
        });
        return;
      }
      sender({
        type: 'patch.files.response',
        requestId: event.requestId,
        ok: false,
        error: { code: 'internal', message: `failed to read file: ${rel}` },
      });
      return;
    }
  }

  // Recursive walk: files and directories, dotfiles included; the file tree and ⌘P both read it.
  if (event.recursive === true) {
    const cap = event.maxEntries ?? 5000;
    // Async and gitignore-aware; dirty state is layered on here.
    const rawEntries = await listFilesRecursive(root, cap);
    const dirtyPaths = daemon.permissions.dirtyFilePaths(event.chatId);
    const gitDirtyRel = await gitDirtyPaths(root);
    const flat: Array<{ name: string; type: 'file' | 'dir'; dirty?: boolean }> = rawEntries.map(
      (e) => {
        if (e.type !== 'file') return e;
        const abs = join(root, e.name);
        const dirty = dirtyPaths.has(abs) || gitDirtyRel.has(e.name);
        return dirty ? { ...e, dirty: true } : e;
      },
    );
    sender({
      type: 'patch.files.response',
      requestId: event.requestId,
      ok: true,
      path: rel,
      entries: flat,
    });
    return;
  }

  try {
    const dirents = readdirSync(target, { withFileTypes: true });
    // Files with a pending permission_request are dirty.
    const dirtyPaths = daemon.permissions.dirtyFilePaths(event.chatId);
    // Dirty means differing from HEAD in the git work-tree; a non-git folder has none.
    const gitDirtyRel = await gitDirtyPaths(root);
    // Dotfiles are listed.
    const entries = dirents.map((d) => {
      if (d.isDirectory()) return { name: d.name, type: 'dir' as const };
      const abs = join(target, d.name);
      const size = statSync(abs).size;
      const relToRoot = relative(root, abs);
      const dirty = dirtyPaths.has(abs) || gitDirtyRel.has(relToRoot);
      return {
        name: d.name,
        type: 'file' as const,
        size,
        ...(dirty ? { dirty: true } : {}),
      };
    });
    sender({
      type: 'patch.files.response',
      requestId: event.requestId,
      ok: true,
      path: rel,
      entries,
    });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, chatId: event.chatId, path: rel },
      'patch.files.request: list failed',
    );
    // Sanitize: do not leak the absolute host path in the wire/HTTP message.
    const code = (err as NodeJS.ErrnoException).code;
    sender({
      type: 'patch.files.response',
      requestId: event.requestId,
      ok: false,
      error:
        code === 'ENOENT' || code === 'ENOTDIR'
          ? { code: 'not_found', message: `no such directory: ${rel || '.'}` }
          : { code: 'internal', message: `failed to list directory: ${rel || '.'}` },
    });
  }
}

/** Creates, renames or deletes one path in a chat's folder; every refusal is a typed code. */
export function handleFileOpRequest(
  event: import('@patch/wire').PatchFileOpRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
): void {
  const outcome = daemon.files.fileOp({
    chatId: event.chatId,
    op: event.op,
    path: event.path,
    ...(event.to !== undefined ? { to: event.to } : {}),
  });
  sender(
    outcome.ok
      ? {
          type: 'patch.file_op.response',
          requestId: event.requestId,
          ok: true,
          path: outcome.path,
        }
      : {
          type: 'patch.file_op.response',
          requestId: event.requestId,
          ok: false,
          error: { code: outcome.code, message: outcome.message },
        },
  );
}

/** spec/14 § Document editor, step 2 of 3: the doc view (mode, suggestions, threads, versions). */
export function handleDocRequest(
  event: import('@patch/wire').PatchDocRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
): void {
  const outcome = daemon.docs.view(event.chatId, event.path);
  sender(
    outcome.ok
      ? { type: 'patch.doc.response', requestId: event.requestId, ok: true, view: outcome.value }
      : {
          type: 'patch.doc.response',
          requestId: event.requestId,
          ok: false,
          error: { code: outcome.code, message: outcome.message },
        },
  );
}

/** Dispatches each document mutation by `action.op` to the Daemon method. */
export function handleDocActionRequest(
  event: import('@patch/wire').PatchDocActionRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
): void {
  const { chatId, path, action } = event;
  const outcome =
    action.op === 'set_mode'
      ? daemon.docs.setMode(chatId, path, action.mode)
      : action.op === 'accept_suggestion'
        ? daemon.docs.acceptSuggestion(chatId, path, action.id)
        : action.op === 'reject_suggestion'
          ? daemon.docs.rejectSuggestion(chatId, path, action.id)
          : action.op === 'accept_all'
            ? daemon.docs.acceptAllSuggestions(chatId, path)
            : action.op === 'reject_all'
              ? daemon.docs.rejectAllSuggestions(chatId, path)
              : action.op === 'add_comment'
                ? daemon.docs.addComment(chatId, path, action.anchor, action.text)
                : action.op === 'reply_comment'
                  ? daemon.docs.replyComment(chatId, path, action.threadId, action.text)
                  : action.op === 'resolve_comment'
                    ? daemon.docs.resolveThread(chatId, path, action.threadId, action.resolved)
                    : daemon.docs.restoreVersion(chatId, path, action.versionId);
  sender(
    outcome.ok
      ? {
          type: 'patch.doc_action.response',
          requestId: event.requestId,
          ok: true,
          view: outcome.value,
        }
      : {
          type: 'patch.doc_action.response',
          requestId: event.requestId,
          ok: false,
          error: { code: outcome.code, message: outcome.message },
        },
  );
}

/** spec/14 § Document editor, step 3 of 3 — opening a `.docx` converts it to the `.md` the editor actually opens. */
export async function handleDocConvertRequest(
  event: import('@patch/wire').PatchDocConvertRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
): Promise<void> {
  const outcome = await daemon.docs.convertDocx(event.chatId, event.path);
  sender(
    outcome.ok
      ? {
          type: 'patch.doc_convert.response',
          requestId: event.requestId,
          ok: true,
          mdPath: outcome.value.mdPath,
          warnings: outcome.value.warnings,
          reused: outcome.value.reused,
        }
      : {
          type: 'patch.doc_convert.response',
          requestId: event.requestId,
          ok: false,
          error: { code: outcome.code, message: outcome.message },
        },
  );
}

/** spec/14 § Document editor, step 3 of 3 — Download/Save as .docx/.pdf/.md from the editor's menu. */
export async function handleDocExportRequest(
  event: import('@patch/wire').PatchDocExportRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
): Promise<void> {
  const outcome = await daemon.docs.exportDoc(event.chatId, event.path, event.format);
  sender(
    outcome.ok
      ? {
          type: 'patch.doc_export.response',
          requestId: event.requestId,
          ok: true,
          path: outcome.value.path,
          mimeType: outcome.value.mimeType,
          dataBase64: outcome.value.buffer.toString('base64'),
          warnings: outcome.value.warnings,
        }
      : {
          type: 'patch.doc_export.response',
          requestId: event.requestId,
          ok: false,
          error: { code: outcome.code, message: outcome.message },
        },
  );
}
