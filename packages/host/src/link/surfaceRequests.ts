import { Daemon } from '../chatRunner.js';
import type { SessionHistory } from '../chat/sessionHistory.js';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { FolderRegistry } from '../folders.js';
import type { FolderTrust } from '../folderTrust.js';
import { draftGoalFor } from '../goalDraft.js';
import { ModelCatalog } from '../modelCatalog.js';

/** Lists a directory under a chat's pinned folder. */
// Skills a chat in `folder` can invoke: the project's `.claude/skills` and the host's `~/.claude/skills` (symlinks followed; commands excluded).
export async function handleSkillsRequest(
  event: import('@patch/wire').PatchSkillsRequestEvent,
  sender: (e: WireEvent) => void,
  logger: Logger,
  folderTrust: Pick<FolderTrust, 'isTrusted'>,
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
    for (const [name, file] of skillDirs(
      folderTrust.isTrusted(folder) ? folder : undefined,
      home,
    ).flatMap(skillsIn)) {
      paths[name] ??= file;
    }
    const names = Object.keys(paths).sort();
    // Each skill's whole frontmatter by field, and each description on its own. Unreadable or field-less files are left out.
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

// Answers the model-picker request from the host catalogue; a backend that cannot answer is an error against it beside the others' models.
export async function handleModelsRequest(
  event: import('@patch/wire').PatchModelsRequestEvent,
  catalog: ModelCatalog,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
): Promise<void> {
  const { models, errors, fetchedAt } = await catalog.read();
  for (const e of errors) logger.warn({ backend: e.backend, err: e.message }, 'model list failed');
  sender({
    type: 'patch.models.response',
    requestId: event.requestId,
    hostId,
    models,
    errors,
    fetchedAt,
    ...(event.forSurfaceId ? { forSurfaceId: event.forSurfaceId } : {}),
  });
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

/** The goal "Until done" offers a chat with none; nothing is set, and a failure says why. */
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

/** Reports or clears the provider session data this host keeps (spec/02 § Session history). */
export async function handleSessionHistoryRequest(
  event: import('@patch/wire').PatchSessionHistoryRequestEvent,
  history: Pick<SessionHistory, 'sizes' | 'clear'>,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
): Promise<void> {
  const reply = (rest: Record<string, unknown>) =>
    sender({
      type: 'patch.session_history.response',
      requestId: event.requestId,
      hostId,
      ...(event.forSurfaceId !== undefined ? { forSurfaceId: event.forSurfaceId } : {}),
      ...rest,
    } as WireEvent);
  if (event.op === 'clear' && event.scope === undefined) {
    reply({ ok: false, error: { code: 'invalid', message: 'clear needs a scope' } });
    return;
  }
  try {
    if (event.op === 'sizes') {
      reply({ ok: true, sizes: await history.sizes() });
    } else {
      reply({ ok: true, cleared: await history.clear(event.scope!) });
    }
  } catch (err) {
    logger.error({ err, op: event.op }, 'patch.session_history.request failed');
    reply({ ok: false, error: { code: 'internal', message: (err as Error).message } });
  }
}
