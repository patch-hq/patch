import { readdirSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ServerApiRpc } from '../accountsClient.js';
import { ChatNotFoundError, FolderNotFoundError, NoModelCatalogueError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import type { ChatState } from '../chatState.js';
import { expandHome } from '../expandHome.js';
import { createChatCommands } from '../link/chatCommands.js';
import { callerId, hostOnly, listedChats, reaching } from './caller.js';
import { Refusal, linkFailure, parseCli, refuse, relayFailure } from './errors.js';
import type { CrossChatDeps } from './crossChat.js';
import {
  SpawnBody,
  chatArchive,
  chatContinueTurn,
  chatDisable,
  chatModel,
  chatResumeNow,
  chatSnooze,
  chatStop,
  chatsFolders,
  chatsUnreadable,
  hostClean,
} from '@patch/wire/control';
import { spawnAccount, spawnOptions, spawnStart } from './spawn.js';
import type { RouteKit } from './kit.js';

const ChatIdBody = z.object({ chatId: z.string().min(1) }).strict();

export interface ChatsDeps extends Pick<
  CrossChatDeps,
  'peekFromServer' | 'stopViaServer' | 'heldAccounts'
> {
  daemon: Daemon;
  /** One REST call to the server over the link; an archive of a chat on another machine goes through it. */
  serverApi: ServerApiRpc;
}

/** Distinct folders of `chats`, most recently used first. */
function recentFolders(chats: ChatState[]): string[] {
  const folders = chats
    .filter((c) => !c.subagent)
    .sort((a, b) => (b.lastUpdated ?? 0) - (a.lastUpdated ?? 0))
    .flatMap((c) => (c.folder ? [c.folder] : []));
  return [...new Set(folders)];
}

/** The subdirectories of the host-side directory `partial` is part way through typing, as absolute paths. */
function folderCompletions(partial: string): string[] {
  const abs = resolve(expandHome(partial));
  const endsWithSep = partial.endsWith('/');
  const dirToScan = endsWithSep ? abs : resolve(abs, '..');
  const leaf = endsWithSep ? '' : abs.slice(abs.lastIndexOf(sep) + 1);
  try {
    return readdirSync(dirToScan, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith(leaf))
      .map((d) => join(dirToScan, d.name));
  } catch {
    // No such parent: the user may still be typing. The folder-existence guard lives on spawn.
    return [];
  }
}

/** The entries of `rel` under a chat's folder; a path that leaves the folder is refused. */
function listChatFolder(
  folder: string,
  rel: string,
): { name: string; type: 'file' | 'dir'; size?: number }[] {
  const root = resolve(folder);
  const target = resolve(join(root, rel));
  if (target !== root && !target.startsWith(root + sep)) {
    throw refuse(400, 'path_escape', 'path escapes the chat folder');
  }
  try {
    // Dotfiles are listed: the file browser shows them.
    return readdirSync(target, { withFileTypes: true }).map((d) =>
      d.isDirectory()
        ? { name: d.name, type: 'dir' as const }
        : { name: d.name, type: 'file' as const, size: statSync(join(target, d.name)).size },
    );
  } catch (err) {
    throw refuse(404, 'not_found', err);
  }
}

export function registerChats(app: FastifyInstance, kit: RouteKit, deps: ChatsDeps): void {
  const { daemon } = deps;
  // Chats this host could not load at all, for `patch doctor`. Only this host can know;
  // every list of chats and their status comes from the server.
  kit.cliRoute(app, chatsUnreadable, () => ({ unreadable: daemon.unreadableChats() }), hostOnly);

  // Host-mediated folder discovery for the CLI's picker and `--folder` completion, from this
  // host's filesystem wherever the CLI runs.
  kit.cliRoute(app, chatsFolders, ({ query, req }) => ({
    recents: recentFolders(listedChats(req, daemon)),
    completions: query.path ? folderCompletions(query.path) : [],
  }));

  // `patch chats get`: the chat's entry and status as the server holds them, for a chat on any
  // host. `:id` is a full chatId or a unique prefix; a prefix of one of this host's chats resolves here.
  app.get<{ Params: { id: string } }>('/chats/:id', async (req) => {
    const chatId = daemon.chatState.resolve(req.params.id)?.chatId ?? req.params.id;
    try {
      const remote = await deps.peekFromServer({
        sourceChatId: callerId(req),
        targetChatId: chatId,
        limit: 1,
      });
      return remote.chat_state;
    } catch (err) {
      throw relayFailure(err);
    }
  });

  // The commands the server link runs; this layer adds body defaults, forwarding to the owning host and the status mapping.
  const chats = createChatCommands(daemon, app.log);

  /** The command on this host's chats; an unknown chat is a 404. */
  const onChat = async <T>(call: () => T | Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (err) {
      if (err instanceof ChatNotFoundError) throw refuse(404, 'not found');
      throw err;
    }
  };

  /**
   * A command on a chat: run here when the chat is this host's, else through the server to the host
   * that has it. With `elsewhere: 'person'` only a person at this host's terminal reaches another
   * host's chat: the server sees this host, not which of its chats asked, so it could not gate one.
   */
  const onOwner = <T>(
    req: FastifyRequest,
    id: string,
    action: string,
    body: unknown,
    here: () => T | Promise<T>,
    elsewhere: 'person' | 'any' = 'person',
  ): Promise<T> =>
    onChat(async () => {
      // Refused here, whichever host has the chat: the server is asked with this host's whole authority.
      const target = reached(req, id);
      if (chats.find(id) !== undefined) return await here();
      if (elsewhere === 'person') hostOnly(req);
      const ans = await deps
        .serverApi({
          method: 'POST',
          path: `/api/chats/${encodeURIComponent(target)}/${action}`,
          ...(body !== undefined && body !== null ? { body } : {}),
        })
        .catch((err: unknown) => {
          throw linkFailure(err, 500);
        });
      if (ans.status >= 400) throw new Refusal(ans.status, ans.body as Refusal['body']);
      return ans.body as T;
    });

  /** `patch stop`: the server routes it to the owning host, so a chat here and a chat elsewhere stop the same way. */
  const stopThroughServer = async (
    req: FastifyRequest,
    chatId: string,
    notFoundCode: string,
  ): Promise<void> => {
    try {
      await deps.stopViaServer({ sourceChatId: callerId(req), targetChatId: chatId });
    } catch (err) {
      const failure = relayFailure(err);
      throw failure.status === 404 ? refuse(404, notFoundCode, err) : failure;
    }
  };

  /** The chat an id or prefix names, for a route that acts on it here rather than through the server's gate. */
  const reached = (req: FastifyRequest, idOrPrefix: string): string =>
    reaching(req, chats.find(idOrPrefix) ?? idOrPrefix, daemon);

  kit.cliRoute(app, chatStop, ({ params, req }) =>
    onChat(async () => {
      // A prefix is expanded against this host's chats; the stop itself goes through the server.
      await stopThroughServer(req, chats.find(params.id) ?? params.id, 'not found');
      return { ok: true };
    }),
  );

  kit.cliRoute(app, chatResumeNow, ({ params, req }) =>
    onOwner(req, params.id, 'resume-now', req.body, () => ({
      ok: true,
      resumed: chats.resumeNow(reached(req, params.id)),
    })),
  );

  kit.cliRoute(app, chatContinueTurn, ({ params, req }) =>
    onOwner(req, params.id, 'continue-turn', req.body, async () => ({
      ok: true,
      continued: await chats.continueTurn(reached(req, params.id)),
    })),
  );

  // The server says what an archive cancelled (a wake, watches, a running turn), so every
  // archive goes through it. A prefix is expanded against this host's chats.
  kit.cliRoute(app, chatArchive, ({ params: { id }, req, reply }) =>
    onChat(async () => {
      const body = req.body as { archived?: boolean } | undefined;
      const chatId = reached(req, id);
      try {
        const ans = await deps.serverApi({
          method: 'POST',
          path: `/api/chats/${encodeURIComponent(chatId)}/archive`,
          body: { archived: body?.archived ?? true },
        });
        return reply.code(ans.status).send(ans.body ?? '');
      } catch (err) {
        throw linkFailure(err, 500);
      }
    }),
  );

  // A refused change (unknown model, no catalogue) is a 400 with the host's code and leaves
  // the chat on the model it had.
  kit.cliRoute(app, chatModel, ({ params: { id }, req }) =>
    onOwner(req, id, 'model', req.body, async () => {
      const model = (req.body as { model?: unknown } | undefined)?.model;
      if (typeof model !== 'string' || model.length === 0) throw refuse(400, 'model is required');
      const chatId = reached(req, id);
      try {
        await chats.setModel(chatId, model);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'unknown_model' || code === 'no_model_catalogue') {
          throw refuse(400, code, err);
        }
        throw err;
      }
      return { ok: true, chatId, model };
    }),
  );

  kit.cliRoute(app, chatDisable, ({ params: { id }, req }) =>
    onOwner(
      req,
      id,
      'disable',
      req.body,
      async () => {
        await chats.disable(
          reached(req, id),
          (req.body as { disabled?: boolean } | undefined)?.disabled ?? true,
        );
        return { ok: true };
      },
      'any',
    ),
  );

  // This host's own chats only: one elsewhere is snoozed by `patch_snooze`, which the account's
  // Let agents control chats setting allows. A past timestamp is a 400; the caller is never given "now".
  kit.cliRoute(app, chatSnooze, ({ params: { id }, req }) =>
    onChat(async () => {
      const snoozedUntil = (req.body as { snoozedUntil?: number | null } | undefined)?.snoozedUntil;
      if (snoozedUntil === undefined) {
        throw refuse(400, 'snoozedUntil is required (number ms epoch or null)');
      }
      const chatId = reached(req, id);
      try {
        await chats.snooze(chatId, snoozedUntil);
      } catch (err) {
        if (err instanceof ChatNotFoundError) throw err;
        throw refuse(400, (err as Error).message);
      }
      return { ok: true };
    }),
  );

  app.get('/list', async (req) => ({
    chats: listedChats(req, daemon).filter((c) => !c.subagent),
  }));

  app.post('/spawn-chat', async (req) => {
    const body = parseCli(SpawnBody, req.body);
    const preferredAccountId = spawnAccount(deps.heldAccounts, body);
    try {
      const start = spawnStart(daemon, req, body);
      return { chatId: await daemon.spawner.spawn(spawnOptions(body, preferredAccountId, start)) };
    } catch (err) {
      if (err instanceof FolderNotFoundError) throw refuse(400, 'folder_not_found', err);
      // A host that has never read a model catalogue has no model to take: said with the
      // wire contract's code, never a 500 and never a guessed model.
      if (err instanceof NoModelCatalogueError) throw refuse(409, err.code, err);
      throw err;
    }
  });

  app.post('/stop-chat', async (req) => {
    const { chatId } = parseCli(ChatIdBody, req.body);
    await stopThroughServer(req, chatId, 'chat_not_found');
    return { ok: true };
  });

  // Removes meta.json entries for chats Claude Code has lost (`patch host clean`).
  kit.cliRoute(app, hostClean, () => daemon.cleanup.cleanStaleChats(), hostOnly);

  // The entries under a chat's pinned folder, for the surfaces' file-browser tree.
  app.get<{ Params: { chatId: string }; Querystring: { path?: string } }>(
    '/internal/files/:chatId',
    async (req) => {
      const state = daemon.chatState.get(reaching(req, req.params.chatId, daemon));
      if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${req.params.chatId}`);
      const rel = (req.query?.path ?? '').replace(/^\/+/, '');
      return { path: rel, entries: listChatFolder(state.folder, rel) };
    },
  );
}
