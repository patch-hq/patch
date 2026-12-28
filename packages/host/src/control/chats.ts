import { readdirSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ServerApiRpc } from '../accountsClient.js';
import { ChatNotFoundError, FolderNotFoundError, NoModelCatalogueError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import type { ChatState } from '../chatState.js';
import { expandHome } from '../expandHome.js';
import { createChatCommands } from '../link/chatCommands.js';
import { sensitiveIn, throwIfSensitive } from '../permission/asking.js';
import { shownChats } from '../permission/reach.js';
import { chatChange, chatRead, diagnostics, onChat, startsTurnIn } from '../permission/uses.js';
import { unmoved } from '../permission/folder.js';
import { freely, type Work } from '../permission/work.js';
import { askingChat, callerId } from './caller.js';
import { askServer, linkFailure, refuse, relayFailure } from './errors.js';
import { chatFiles, chatGet, chatSpawnHere, chatStopHere, chatsHere } from './hostRoutes.js';
import type { CrossChatDeps } from './crossChat.js';
import {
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
import { asks, open, serverDecides, type Attempt, type RouteKit } from './kit.js';

export interface ChatsDeps extends Pick<
  CrossChatDeps,
  'peekFromServer' | 'stopViaServer' | 'snoozeViaServer' | 'heldAccounts'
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
  kit.cliRoute(
    app,
    chatsUnreadable,
    asks(() => ({
      uses: [diagnostics(daemon.hostId, 'List the chats it could not load')],
      value: 'unreadable',
      run: () => ({ unreadable: daemon.unreadableChats() }),
    })),
  );

  // Host-mediated folder discovery for the CLI's picker and `--folder` completion, from this
  // host's filesystem wherever the CLI runs.
  kit.cliRoute(
    app,
    chatsFolders,
    open(({ query, req }) => ({
      recents: recentFolders(shownChats(req, daemon)),
      completions: query.path ? folderCompletions(query.path) : [],
    })),
  );

  // `patch chats get`: the chat's entry and status as the server holds them, for a chat on any
  // host. `:id` is a full chatId or a unique prefix; a prefix of one of this host's chats resolves here.
  kit.route(
    app,
    chatGet,
    serverDecides(async ({ params: { id }, req, attempt }) => {
      const targetChatId = daemon.chatState.resolve(id)?.chatId ?? id;
      try {
        const remote = await attempt((asking) =>
          deps.peekFromServer({ sourceChatId: callerId(req), targetChatId, limit: 1 }, asking),
        );
        return remote.chat_state;
      } catch (err) {
        throw relayFailure(err);
      }
    }),
  );

  // The commands the server link runs; this layer adds body defaults, forwarding to the owning host and the status mapping.
  const chats = createChatCommands(daemon, app.log);

  /**
   * A change to a chat: worked out here when the chat is this host's, else sent through the server to the
   * host that has it, which decides about it there.
   */
  const onOwner = <T>(
    { params, req, attempt }: { params: { id: string }; req: FastifyRequest; attempt: Attempt },
    action: string,
    here: (chatId: string) => {
      change: string;
      value?: string;
      startsTurn?: true;
      run: () => T | Promise<T>;
    },
  ): Work<T> => {
    const chatId = chats.find(params.id);
    if (chatId === undefined) {
      const path = `/api/chats/${encodeURIComponent(params.id)}/${action}`;
      const body = req.body ?? undefined;
      const call = { method: 'POST' as const, path, ...(body !== undefined ? { body } : {}) };
      return freely(() =>
        attempt(
          (asking) =>
            askServer(deps.serverApi, { ...call, ...askingChat(req), ...asking }) as Promise<T>,
        ),
      );
    }
    const { change, value, startsTurn, run } = here(chatId);
    const use = chatChange(chatId, change, value);
    return {
      uses: startsTurn ? startsTurnIn(req, chatId, use) : onChat(req, chatId, daemon, use),
      value: { chatId, action, value },
      run: async () => {
        try {
          return await run();
        } catch (err) {
          throw err instanceof ChatNotFoundError ? refuse(404, 'not found') : err;
        }
      },
    };
  };

  /** `patch stop`: the server routes it to the owning host, so a chat here and a chat elsewhere stop the same way. */
  const stopThroughServer = async (
    { req, attempt }: { req: FastifyRequest; attempt: Attempt },
    targetChatId: string,
    notFoundCode: string,
  ): Promise<{ ok: boolean }> => {
    try {
      await attempt((asking) =>
        deps.stopViaServer({ sourceChatId: callerId(req), targetChatId }, asking),
      );
      return { ok: true };
    } catch (err) {
      const failure = relayFailure(err);
      throw failure.status === 404 ? refuse(404, notFoundCode, err) : failure;
    }
  };

  // A prefix is expanded against this host's chats; the stop itself goes through the server.
  kit.cliRoute(
    app,
    chatStop,
    serverDecides((ctx) =>
      stopThroughServer(ctx, chats.find(ctx.params.id) ?? ctx.params.id, 'not found'),
    ),
  );

  kit.cliRoute(
    app,
    chatResumeNow,
    asks((ctx) =>
      onOwner(ctx, 'resume-now', (chatId) => ({
        change: 'Resume it now',
        run: () => ({ ok: true, resumed: chats.resumeNow(chatId) }),
      })),
    ),
  );

  kit.cliRoute(
    app,
    chatContinueTurn,
    asks((ctx) =>
      onOwner(ctx, 'continue-turn', (chatId) => ({
        change: 'Continue its last turn',
        startsTurn: true,
        run: async () => ({ ok: true, continued: await chats.continueTurn(chatId) }),
      })),
    ),
  );

  // The server says what an archive cancelled (a wake, watches, a running turn), so every
  // archive goes through it. A prefix is expanded against this host's chats.
  kit.cliRoute(
    app,
    chatArchive,
    serverDecides(async ({ params: { id }, req, reply, attempt }) => {
      const body = req.body as { archived?: boolean } | undefined;
      const path = `/api/chats/${encodeURIComponent(chats.find(id) ?? id)}/archive`;
      const call = {
        method: 'POST' as const,
        path,
        body: { archived: body?.archived ?? true },
        ...askingChat(req),
      };
      try {
        const ans = await attempt(async (asking) => {
          const answer = await deps.serverApi({ ...call, ...asking });
          throwIfSensitive(sensitiveIn(answer));
          return answer;
        });
        return reply.code(ans.status).send(ans.body ?? '');
      } catch (err) {
        throw linkFailure(err, 500);
      }
    }),
  );

  // A refused change (unknown model, no catalogue) is a 400 with the host's code and leaves
  // the chat on the model it had.
  kit.cliRoute(
    app,
    chatModel,
    asks((ctx) =>
      onOwner(ctx, 'model', (chatId) => {
        const model = (ctx.req.body as { model?: unknown } | undefined)?.model;
        if (typeof model !== 'string' || model.length === 0) throw refuse(400, 'model is required');
        return {
          change: 'Change its model',
          value: model,
          run: async () => {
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
          },
        };
      }),
    ),
  );

  kit.cliRoute(
    app,
    chatDisable,
    asks((ctx) =>
      onOwner(ctx, 'disable', (chatId) => {
        const off = (ctx.req.body as { disabled?: boolean } | undefined)?.disabled ?? true;
        return {
          change: off ? 'Turn it off' : 'Turn it on',
          value: String(off),
          run: async () => {
            await chats.disable(chatId, off);
            return { ok: true };
          },
        };
      }),
    ),
  );

  // Through the server, like `patch stop`, so a chat here and a chat elsewhere snooze the same way.
  // A past timestamp is refused by the host that has the chat; the caller is never given "now".
  kit.cliRoute(
    app,
    chatSnooze,
    serverDecides(async ({ params: { id }, req, attempt }) => {
      const snoozedUntil = (req.body as { snoozedUntil?: number | null } | undefined)?.snoozedUntil;
      if (snoozedUntil === undefined) {
        throw refuse(400, 'snoozedUntil is required (number ms epoch or null)');
      }
      const snooze = {
        sourceChatId: callerId(req),
        targetChatId: chats.find(id) ?? id,
        snoozedUntil,
      };
      try {
        await attempt((asking) => deps.snoozeViaServer(snooze, asking));
      } catch (err) {
        throw relayFailure(err);
      }
      return { ok: true };
    }),
  );

  kit.route(
    app,
    chatsHere,
    open(({ req }) => ({ chats: shownChats(req, daemon).filter((c) => !c.subagent) })),
  );

  kit.cliRoute(
    app,
    chatSpawnHere,
    asks(({ body, req }) => {
      const failure = (err: unknown): unknown => {
        if (err instanceof FolderNotFoundError) return refuse(400, 'folder_not_found', err);
        // A host that has never read a model catalogue has no model to take: said with the
        // wire contract's code, never a 500 and never a guessed model.
        if (err instanceof NoModelCatalogueError) return refuse(409, err.code, err);
        return err;
      };
      try {
        const account = spawnAccount(deps.heldAccounts, body);
        const { start, needs, pinned } = spawnStart(daemon, req, body, account);
        const chat = spawnOptions(body, account, start);
        return {
          uses: needs,
          value: { chat, pinned },
          run: async () => {
            try {
              const folder = pinned !== undefined ? unmoved(pinned) : chat.folder;
              return { chatId: await daemon.spawner.spawn({ ...chat, folder }) };
            } catch (err) {
              throw failure(err);
            }
          },
        };
      } catch (err) {
        throw failure(err);
      }
    }),
  );

  kit.cliRoute(
    app,
    chatStopHere,
    serverDecides((ctx) => stopThroughServer(ctx, ctx.body.chatId, 'chat_not_found')),
  );

  // Removes meta.json entries for chats Claude Code has lost (`patch host clean`).
  kit.cliRoute(
    app,
    hostClean,
    asks(() => ({
      uses: [{ action: 'computer.clean', subject: { computer: daemon.hostId } }],
      value: 'clean',
      run: () => daemon.cleanup.cleanStaleChats(),
    })),
  );

  // The entries under a chat's pinned folder, for the surfaces' file-browser tree.
  kit.route(
    app,
    chatFiles,
    asks(({ params: { chatId }, query, req }) => {
      const rel = (query.path ?? '').replace(/^\/+/, '');
      return {
        uses: onChat(req, chatId, daemon, chatRead(chatId, 'files')),
        value: { chatId, rel },
        run: () => {
          const state = daemon.chatState.get(chatId);
          if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
          return { path: rel, entries: listChatFolder(state.folder, rel) };
        },
      };
    }),
  );
}
