import { execFileSync } from 'node:child_process';
import { Daemon } from '../chatRunner.js';
import { AttachmentChatNotFoundError } from '../chatAttachments.js';
import { gitDirtyPaths } from '../git-dirty.js';
import { isInsideGitWorkTree } from '../git-presence.js';
import { listFilesRecursive } from '../files-recursive.js';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { InvalidSecretKeyError, type SecretsStore } from '../secrets.js';

/**
 * spec/07 § End-to-end voice transport — transcribe a mobile voice-note clip.
 *
 * The server round-trips the uploaded m4a (base64) over the host link; the
 * host runs it through its Whisper backend's "uploaded clip" path (Groq
 * accepts m4a directly; the local faster-whisper backend refuses it with a
 * typed `unsupported_format`) and replies with the transcript or a typed error.
 * The server, on `ok`, injects the transcript as the chat's next user turn.
 * NO FALLBACK — every failure is reported, never swallowed into a blank note.
 */
/**
 * spec/14 & spec/15 § Composer — store an uploaded attachment under the chat's
 * dir so a later `chat.input` carrying its ref can be fed into the turn by path.
 *
 * The server owns the HTTP upload route + a serving-copy for inline rendering;
 * it round-trips the bytes here (base64) because Claude runs on the host and
 * can only read files on the host's filesystem. NO FALLBACK — an unknown chat
 * or a decode/write failure is reported as a typed error, never swallowed.
 */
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

/**
 * spec/14 & spec/15 § Composer → Attachments (step 3 of 3) — free a
 * composer-draft attachment the server has already dropped, whose bytes
 * live only on the host (Claude's cwd). Best-effort by design (see
 * `host.deleteAttachment`'s doc): a missing file is already the desired
 * end state, so only an unknown-chat/write failure is reported as a typed
 * error — never swallowed, but never fatal to the caller either.
 */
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

/**
 * spec/15 § Secrets: apply a surface-originated secret write to the host-owned
 * store and ack it on the same peer. On success also publish `secrets.updated`
 * so every mirror + surface reflects the write immediately. A set with an
 * invalid key is rejected (`invalid_key`); deleting an absent key is
 * `not_found`. NO FALLBACK — an unexpected fs error is reported as `internal`,
 * never swallowed.
 */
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
    // G3: `ref: 'head'` returns the git HEAD blob (for "view diff vs HEAD").
    // G3-d1 (NO FALLBACK): if the chat folder is not a git work-tree, or has no
    // HEAD commit, there is NO baseline to diff against. We must NOT silently
    // return an empty baseline — that masks the missing git history and makes
    // the diff editor render the whole file as a brand-new addition. Instead we
    // reject loudly with `no_head_baseline` (→ 409 at the HTTP boundary). A file
    // that IS in a git repo with a HEAD but is merely untracked still yields an
    // empty string (genuinely no prior committed content — that is the truth,
    // not a fallback).
    if (event.ref === 'head') {
      // First establish that there is a HEAD baseline at all. `git rev-parse
      // --verify HEAD` fails on a non-git folder OR a repo with no commits yet.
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
        // Repo has a HEAD but this path is untracked / not in HEAD → genuinely
        // empty baseline (the file has no committed prior content).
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
        // G3-d3: requesting file content of a directory is a client error, not
        // a bad-gateway condition. Report `not_a_file` (→ 400).
        sender({
          type: 'patch.files.response',
          requestId: event.requestId,
          ok: false,
          error: { code: 'not_a_file', message: 'path is a directory, not a file' },
        });
        return;
      }
      // Editor overhaul (binary preview): `encoding: 'base64'` reads the file
      // as raw bytes rather than decoding as UTF-8 — the working-tree text
      // path (no `encoding`) is unchanged, this is purely additive. Backs
      // `GET /api/chats/:id/files/raw` (images/PDF), which needs the actual
      // bytes, not whatever UTF-8 decoding does to a PNG.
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
      // G3-d2: a missing path is a client-side not-found. Report it as
      // `not_found` (→ 404) with a SANITIZED message that does NOT leak the
      // absolute host filesystem path. Only the chat-relative path is echoed.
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

  // Group 20 fix #5: recursive walk for project-wide ⌘P. Editor overhaul
  // (hierarchical tree): this is now ALSO the single source the file browser
  // builds its whole nested tree from client-side (`buildFileTree` in
  // EditorRail.tsx), so directories are listed too, not just files — without
  // that, an empty directory (or one the user hasn't yet opened a file
  // inside) could never appear as a row to expand. Dotfiles are included for
  // the same reason the non-recursive listing below includes them: the
  // browser is for poking around the whole repo, and `.env.local` /
  // `.claude/skills/...` are exactly the kind of thing someone opens it to
  // find — the old "skip dotfiles as ⌘P search noise" behaviour no longer
  // makes sense now this walk also backs the visible tree, not only ⌘P.
  if (event.recursive === true) {
    const cap = event.maxEntries ?? 5000;
    // `listFilesRecursive` (files-recursive.ts) is now the hierarchical
    // tree's ONLY data source, not just ⌘P's — async (never blocks the
    // host's event loop), gitignore-aware via `git ls-files`, and cached.
    // It returns bare {name,type} pairs; dirty-state is layered on here,
    // exactly like the non-recursive listing below, so the pending-dot
    // marker works at any depth in the tree, not only inside whichever
    // single directory used to be "current".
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
    // Group 20 fix #5: mark files dirty if there's an in-flight permission_request
    // proposing to edit them.
    const dirtyPaths = daemon.permissions.dirtyFilePaths(event.chatId);
    // G3-d3: the green ● must reflect an ACTUAL on-disk pending change, NOT
    // merely that the agent referenced/edited the file earlier in the chat. The
    // authoritative source is the git work-tree: a file whose working-tree
    // content differs from its committed baseline (modified or untracked) is
    // genuinely dirty; a file the agent edited but whose content now matches
    // HEAD is NOT. Compute the set of git-dirty paths (relative to the work-tree
    // root) once for this listing. A non-git folder yields an empty set (no
    // baseline to diff against → only pending permissions mark a file dirty).
    const gitDirtyRel = await gitDirtyPaths(root);
    // Dotfiles ARE listed here — the file browser is for poking around the
    // whole repo, and a hidden config file (`.env.local`, etc.) is exactly
    // the kind of thing someone opens the browser to find. (Editor overhaul:
    // this single-directory listing is no longer called by the web client at
    // all — the hierarchical tree and ⌘P both read `recursive: true` only —
    // left in place as it costs nothing dead, but don't extend it.)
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

/**
 * Server asked to create / rename / delete one path inside a chat's folder
 * (REST `POST /api/chats/:id/files` → spec/03 § Files). The host owns the
 * filesystem, so it owns both the guard and the answer: every refusal comes
 * back as a typed code the surface shows the user, and nothing is ever
 * silently skipped.
 */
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

/**
 * spec/14 § Document editor, step 2 of 3: every surface-facing mutation —
 * mode switch, accept/reject (one or all), comment/reply/resolve, restore —
 * dispatched by `action.op` to the matching `Daemon` method, each already
 * shaped as `{ok:true, value}|{ok:false, code, message}`.
 */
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
