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
import { draftGoalFor } from '../goalDraft.js';
import { ModelCatalog } from '../modelCatalog.js';

/** Lists a directory under a chat's pinned folder. */
// Skills a chat in `folder` can invoke: the project's `.claude/skills` and the host's `~/.claude/skills` (symlinks followed; commands excluded).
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
  /** One directory's skills: name paired with its file, path kept as joined. */
  const skillsIn = (dir: string): Array<[name: string, file: string]> => {
    if (!existsSync(dir)) return [];
    const out: Array<[string, string]> = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      let isDir: boolean;
      try {
        // stat, not the dirent: skills are often symlinks.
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
    // Project skills first, so the project's copy wins.
    const paths: Record<string, string> = {};
    for (const [name, file] of skillDirs(folder, home).flatMap(skillsIn)) {
      paths[name] ??= file;
    }
    const names = Object.keys(paths).sort();
    // Each skill's whole frontmatter by field; `descriptions` stays for older surfaces. Unreadable or field-less files are left out.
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

// Answers the model-picker request from the host catalogue; a credential or upstream failure is `ok:false`.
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
  // Each entry names its backend; a failed backend is an error against it beside the others' models.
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

/** Translates natural-language schedule input; a null from the translator is `ok:false`, never a guessed RRULE. */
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

/** The Summarise button; a null or throw is `ok:false`. */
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

/** The goal "Snooze until complete" offers a chat with none; nothing is set, and a failure says why. */
export async function handleGoalDraftRequest(
  event: import('@patch/wire').PatchGoalDraftRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
  logger: Logger,
): Promise<void> {
  try {
    const goal = await draftGoalFor(
      daemon.opts.draftGoal,
      event.chatId,
      daemon.chatState.require(event.chatId),
    );
    sender({ type: 'patch.goal_draft.response', requestId: event.requestId, ok: true, goal });
  } catch (err) {
    const message = (err as Error).message;
    logger.warn({ err: message, chatId: event.chatId }, 'patch.goal_draft.request: draft failed');
    sender({
      type: 'patch.goal_draft.response',
      requestId: event.requestId,
      ok: false,
      error: message,
    });
  }
}

/** Lists a directory's child directories (or the roots); an escape or missing dir is `folder_not_found`. */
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
      // A timeout reaches the surface as `internal` with a plain message.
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

/** Retires this host's old copy of a chat moved before linked chats; every outcome is answered. */
/** The asked folders that are not a directory here. */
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

/** Takes over each chat from the server's high-water mark; one that cannot be taken is named with why. */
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
    // The only thing a server still asks: retire an old copy.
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
