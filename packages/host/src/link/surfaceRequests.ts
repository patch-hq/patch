import { AcpRegistry } from '../acpRegistry.js';
import { CodexAccounts } from '../codexAccounts.js';
import { ModelEndpointRegistry } from '../modelEndpoints.js';
import { statSync } from 'node:fs';
import { Daemon } from '../chatRunner.js';
import { ChatMoveError } from '../chatMove.js';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { CLAUDE_BACKEND_ID } from '../host.js';
import { collectModels } from '../link/hostOps.js';
import { FolderRegistry } from '../folders.js';
import { ModelCatalog } from '../modelCatalog.js';

/**
 * Group 19: server asked for a directory listing under a chat's pinned
 * folder. Resolve via chatState, sandbox, and reply on the same WS peer.
 */
// List the skills a chat in `folder` can actually invoke — what typing `/name`
// in the composer would reach (spec/14 § Composer — skill autocomplete). Backs
// the job-editor's Skill picker too (the host owns the project filesystem;
// the server round-trips this RPC). A folder with none is NOT an error.
//
// Two places, because a skill is either the project's or the host's, and a
// host-level skill applies in every folder on it — so the picker offered
// less than the agent behind it would actually run:
//
//   <folder>/.claude/skills      the project's own
//   ~/.claude/skills             the host's, which apply in every folder
//
// SKILLS ONLY — `.claude/commands` is deliberately not read. A command is a
// different thing from a skill and the picker is not a list of everything that
// could be typed after a slash.
//
// Symlinks are followed: a skills directory is often a link to where the repo
// really keeps them, so entries are stat'd rather than read off the dirent's own
// type, which reports a symlinked skill as neither file nor directory.
export async function handleSkillsRequest(
  event: import('@patch/wire').PatchSkillsRequestEvent,
  sender: (e: WireEvent) => void,
  logger: Logger,
): Promise<void> {
  const { readdirSync, existsSync, statSync, readFileSync } = await import('node:fs');
  const { resolve: pathResolve, join } = await import('node:path');
  const { homedir } = await import('node:os');
  const { parseFrontmatterFields } = await import('../claudeSettings.js');
  const { skillDirs } = await import('../projectSkills.js');
  const folder = pathResolve(event.folder);
  if (!existsSync(folder)) {
    sender({
      type: 'patch.skills.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'folder_not_found', message: `folder not found: ${event.folder}` },
    });
    return;
  }
  /**
   * What one directory offers, in either shape: the skill's name paired with
   * the file that defines it. The path is kept AS JOINED (not realpath'd) so a
   * skills directory that is a symlink still reports its file under `folder` —
   * a surface resolves the path against the folder to reach it.
   */
  const skillsIn = (dir: string): Array<[name: string, file: string]> => {
    if (!existsSync(dir)) return [];
    const out: Array<[string, string]> = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      let isDir: boolean;
      try {
        // `stat`, not the dirent: a symlinked skill reports as a symlink, and
        // this layout is built out of symlinks.
        isDir = statSync(path).isDirectory();
      } catch {
        continue; // a dangling symlink offers nothing.
      }
      if (isDir) {
        if (existsSync(join(path, 'SKILL.md'))) out.push([entry.name, join(path, 'SKILL.md')]);
      } else if (entry.name.endsWith('.md')) {
        out.push([entry.name.slice(0, -'.md'.length), path]);
      }
    }
    return out;
  };
  const home = process.env['HOME'] ?? homedir();
  try {
    // The project's own skills first, so a name defined in both places resolves
    // to the project's copy — the same precedence the name list has always had.
    const paths: Record<string, string> = {};
    for (const [name, file] of skillDirs(folder, home).flatMap(skillsIn)) {
      paths[name] ??= file;
    }
    const names = Object.keys(paths).sort();
    // Each skill's WHOLE frontmatter block, keyed by field name
    // (`parseFrontmatterFields` in `claudeSettings.ts`) — plus `descriptions`,
    // kept alongside for a surface still on an older wire contract that only
    // reads that field. A file that fails to read, or whose frontmatter has no
    // fields at all, is left out of both maps rather than added empty — "no
    // frontmatter found" and "found, and it's empty" are different facts.
    const descriptions: Record<string, string> = {};
    const frontmatter: Record<string, Record<string, string>> = {};
    for (const name of names) {
      let text: string;
      try {
        text = readFileSync(paths[name]!, 'utf8');
      } catch {
        continue;
      }
      const fields = parseFrontmatterFields(text);
      if (Object.keys(fields).length > 0) frontmatter[name] = fields;
      if (fields.description) descriptions[name] = fields.description;
    }
    sender({
      type: 'patch.skills.response',
      requestId: event.requestId,
      ok: true,
      skills: names,
      paths,
      descriptions,
      frontmatter,
    });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, folder: event.folder },
      'patch.skills.request: list failed',
    );
    sender({
      type: 'patch.skills.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'internal', message: (err as Error).message },
    });
  }
}

// spec/02 § Model catalogue — answer the surface's model-picker request from the
// host's catalogue (Anthropic's model list, read with the Claude OAuth
// credential, cached on a TTL). NO FALLBACK: a credential/upstream failure comes
// back as `ok:false` with the reason, never a hand-maintained list.
export async function handleModelsRequest(
  event: import('@patch/wire').PatchModelsRequestEvent,
  catalog: ModelCatalog,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
  codex?: CodexAccounts,
  endpoints?: ModelEndpointRegistry,
  acp?: AcpRegistry,
): Promise<void> {
  // Every entry names the backend serving it, and a backend that failed is
  // returned as an error AGAINST THAT BACKEND alongside the models that did
  // resolve — a host with an expired credential on one backend still offers the
  // other's models (spec/02 § Model catalogue). NO FALLBACK: a failure is never
  // papered over with a hand-maintained list.
  if (codex) {
    const { models, errors } = await collectModels({ catalog, codex, endpoints, acp });
    sender({
      type: 'patch.models.response',
      requestId: event.requestId,
      hostId,
      models,
      errors,
      fetchedAt: new Date().toISOString(),
      ...(event.forSurfaceId ? { forSurfaceId: event.forSurfaceId } : {}),
    });
    return;
  }
  try {
    const snapshot = await catalog.get();
    sender({
      type: 'patch.models.response',
      requestId: event.requestId,
      hostId,
      models: snapshot.models.map((m) => ({ ...m, backend: CLAUDE_BACKEND_ID })),
      errors: [],
      fetchedAt: snapshot.fetchedAt,
      ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
    });
  } catch (err) {
    const message = (err as Error).message;
    logger.warn({ err: message }, 'patch.models.request: catalogue read failed');
    sender({
      type: 'patch.models.response',
      requestId: event.requestId,
      hostId,
      models: [],
      errors: [
        {
          backend: CLAUDE_BACKEND_ID,
          code: /oauth/i.test(message) ? 'oauth_unavailable' : 'upstream',
          message,
        },
      ],
      ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
    });
  }
}

/**
 * spec/08 § Recurrence — the job editor's natural-language schedule input.
 * Runs the one-shot translator and answers `patch.recurrence.translate.response`.
 * NO FALLBACK: a null from the translator (OAuth miss, SDK error, timeout, or
 * the model's own "UNSURE") becomes `ok:false` with a reason, never a guessed
 * RRULE — the server still re-validates and re-describes whatever comes back
 * `ok:true` before it ever reaches a client (see recurrenceTranslate.ts's header).
 */
export async function handleRecurrenceTranslateRequest(
  event: import('@patch/wire').PatchRecurrenceTranslateRequestEvent,
  translate: (input: {
    requestId: string;
    phrase: string;
    folder: string;
  }) => Promise<string | null>,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
  patchHome: string,
): Promise<void> {
  try {
    const rrule = await translate({
      requestId: event.requestId,
      phrase: event.phrase,
      folder: patchHome,
    });
    if (rrule === null) {
      sender({
        type: 'patch.recurrence.translate.response',
        requestId: event.requestId,
        hostId,
        ok: false,
        error: 'could not confidently translate that phrase into a schedule',
        ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
      });
      return;
    }
    sender({
      type: 'patch.recurrence.translate.response',
      requestId: event.requestId,
      hostId,
      ok: true,
      rrule,
      ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
    });
  } catch (err) {
    const message = (err as Error).message;
    logger.warn({ err: message }, 'patch.recurrence.translate.request: translation failed');
    sender({
      type: 'patch.recurrence.translate.response',
      requestId: event.requestId,
      hostId,
      ok: false,
      error: message,
      ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
    });
  }
}

/**
 * spec/14 § Message links — the Summarise button. Runs the one-shot and answers
 * `patch.link_summary.response`. NO FALLBACK: a null or a throw is `ok:false`
 * with a reason, never an empty summary.
 */
export async function handleLinkSummaryRequest(
  event: import('@patch/wire').PatchLinkSummaryRequestEvent,
  summarise: (input: {
    requestId: string;
    prompt: string;
    url: string;
    text: string;
    folder: string;
  }) => Promise<string | null>,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
  patchHome: string,
): Promise<void> {
  const fail = (error: string): void =>
    sender({
      type: 'patch.link_summary.response',
      requestId: event.requestId,
      hostId,
      ok: false,
      error,
    });
  try {
    const summary = await summarise({
      requestId: event.requestId,
      prompt: event.prompt,
      url: event.url,
      text: event.text,
      folder: patchHome,
    });
    if (summary === null) {
      fail('no account could produce a summary');
      return;
    }
    sender({
      type: 'patch.link_summary.response',
      requestId: event.requestId,
      hostId,
      ok: true,
      summary,
    });
  } catch (err) {
    const message = (err as Error).message;
    logger.warn({ err: message }, 'patch.link_summary.request: summary failed');
    fail(message);
  }
}

/**
 * spec/04 § Browsing (directory listing) — the folder BROWSER. The server asks
 * the host to list a directory's child directories (or, with no `dir`, the
 * browsable roots). The host owns the filesystem and confines listing to its
 * project roots via `FolderRegistry.browse`; a traversal escape / missing dir
 * comes back as `folder_not_found` (NO FALLBACK — never a listing of `/`).
 */
export async function handleFoldersBrowseRequest(
  event: import('@patch/wire').PatchFoldersBrowseRequestEvent,
  folderRegistry: FolderRegistry,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
): Promise<void> {
  try {
    const result = await folderRegistry.browse(event.dir, { create: event.create === true });
    sender({
      type: 'patch.folders.browse.response',
      requestId: event.requestId,
      hostId,
      ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
      ok: true,
      dir: result.dir,
      parent: result.parent,
      entries: result.entries,
    });
  } catch (err) {
    const raw = (err as { code?: string }).code;
    const code =
      raw === 'folder_not_found' || raw === 'still_opening' || raw === 'permission_denied'
        ? raw
        : 'internal';
    if (code === 'internal') {
      // A listing that timed out reaches the surface as `internal` carrying the
      // plain-language message (the wire code set is closed).
      logger.warn(
        { err: (err as Error).message, dir: event.dir },
        'patch.folders.browse.request: list failed',
      );
    }
    sender({
      type: 'patch.folders.browse.response',
      requestId: event.requestId,
      hostId,
      ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
      ok: false,
      error: { code, message: (err as Error).message },
    });
  }
}

/**
 * A server's request to retire this host's old copy of a chat that a move
 * before linked chats took over (spec/04 § Moving to another host). Every
 * outcome is answered, so a refusal comes back as a refusal, not as silence.
 */
/** spec/11 § Replacing a host: the asked folders that are not a directory here. */
export function answerFoldersCheck(
  event: import('@patch/wire').PatchFoldersCheckRequestEvent,
  hostId: string,
): import('@patch/wire').PatchFoldersCheckResponseEvent {
  const missing = event.folders.filter((folder) => {
    try {
      return !statSync(folder).isDirectory();
    } catch {
      return true;
    }
  });
  return { type: 'patch.folders_check.response', requestId: event.requestId, hostId, missing };
}

/**
 * spec/11 § Replacing a host: take over each chat, continuing from the server's
 * high-water mark. One chat that cannot be taken is named with why; the rest
 * still come.
 */
export function answerChatAdopt(
  event: import('@patch/wire').PatchChatAdoptRequestEvent,
  daemon: Daemon,
  logger: Logger,
  hostId: string,
): import('@patch/wire').PatchChatAdoptResponseEvent {
  const adopted: string[] = [];
  const refused: Array<{ chatId: string; message: string }> = [];
  for (const chat of event.chats) {
    try {
      daemon.specialThread.adopt(chat);
      adopted.push(chat.chatId);
    } catch (err) {
      const message = (err as Error).message;
      logger.error({ chatId: chat.chatId, err: message }, 'replace host: chat not taken over');
      refused.push({ chatId: chat.chatId, message });
    }
  }
  logger.info(
    { adopted: adopted.length, refused: refused.length },
    'replace host: chats taken over',
  );
  return {
    type: 'patch.chat_adopt.response',
    requestId: event.requestId,
    hostId,
    adopted,
    refused,
  };
}

export function handleChatMoveRequest(
  event: import('@patch/wire').PatchChatMoveRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
): void {
  const base = {
    type: 'patch.chat_move.response' as const,
    requestId: event.requestId,
    hostId,
    chatId: event.chatId,
    op: event.op,
  };
  try {
    // A server only asks one thing any more: retire an old copy a move before
    // linked chats left here (spec/04 § Moving to another host).
    if (event.op === 'retire' && event.force === true) {
      // Stopping running work takes a moment: answer when done.
      void daemon.lifecycle
        .retireTakenOverChat(event.chatId)
        .then(() => sender({ ...base, ok: true }))
        .catch(refuse);
      return;
    }
    throw new ChatMoveError(
      'unsupported',
      `this host no longer copies chats between hosts (${event.op}); moving starts a new linked chat`,
    );
  } catch (err) {
    refuse(err);
  }
  function refuse(err: unknown): void {
    const code = err instanceof ChatMoveError ? err.code : 'internal';
    const message = (err as Error).message;
    logger.warn({ op: event.op, chatId: event.chatId, code, err: message }, 'chat move refused');
    sender({ ...base, ok: false, error: { code, message } });
  }
}
