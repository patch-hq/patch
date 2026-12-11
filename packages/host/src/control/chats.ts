import { readdirSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ServerApiRpc } from '../accountsClient.js';
import { ChatNotFoundError, FolderNotFoundError, NoModelCatalogueError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import { expandHome } from '../expandHome.js';
import { createChatCommands, type ChatCommands } from '../link/chatCommands.js';
import {
  INTERRUPT_UNSUPPORTED,
  Refusal,
  linkFailure,
  parseCli,
  refuse,
  relayFailure,
} from './errors.js';
import type { CrossChatDeps } from './crossChat.js';
import { SpawnBody } from './contract/index.js';
import { spawnAccount, spawnOptions } from './spawn.js';
import type { RouteKit } from './kit.js';

export interface ChatsDeps extends Pick<
  CrossChatDeps,
  'peekFromServer' | 'stopRemoteChat' | 'heldAccounts'
> {
  daemon: Daemon;
  /** One REST call to the server over the link; an archive of a chat on another machine goes through it. */
  serverApi: ServerApiRpc;
}

const ChatIdBody = z.object({ chatId: z.string().min(1) }).strict();

/** Stops a chat on this host; a provider that cannot interrupt is a 409. */
export async function stopOrRefuse(chats: ChatCommands, id: string): Promise<void> {
  if (!(await chats.stop(id, { by: 'other' }))) throw new Refusal(409, INTERRUPT_UNSUPPORTED);
}

/** Distinct folders of this host's own chats, most recently used first. */
function recentFolders(daemon: Daemon): string[] {
  const chats = daemon.listAll().filter((c) => !c.subagent) as Array<{
    folder?: string;
    lastUpdated?: number;
  }>;
  const folders = chats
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

export function registerChats(app: FastifyInstance, _kit: RouteKit, deps: ChatsDeps): void {
  const { daemon } = deps;
  // Chats this host could not load at all, for `patch doctor`. Only this host can know;
  // every list of chats and their status comes from the server.
  app.get('/chats/unreadable', async () => ({ unreadable: daemon.unreadableChats() }));

  // Host-mediated folder discovery for the CLI's picker and `--folder` completion, from this
  // host's filesystem wherever the CLI runs.
  app.get<{ Querystring: { path?: string } }>('/chats/folders', async (req) => {
    const partial = req.query?.path;
    return {
      recents: recentFolders(daemon),
      completions: partial ? folderCompletions(partial) : [],
    };
  });

  // `patch chats get`: the chat's entry and status as the server holds them, for a chat on any
  // host. `:id` is a full chatId or a unique prefix; a prefix of one of this host's chats resolves here.
  app.get<{ Params: { id: string } }>('/chats/:id', async (req) => {
    const chatId = daemon.chatState.resolve(req.params.id)?.chatId ?? req.params.id;
    try {
      const remote = await deps.peekFromServer({
        sourceChatId: 'cli',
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
  const chatRoute = <B>(
    path: string,
    run: (c: typeof chats, id: string, body: B, reply: FastifyReply) => Promise<unknown>,
  ): void => {
    app.post<{ Params: { id: string }; Body: B }>(`/chats/:id/${path}`, async (req, reply) => {
      try {
        return await run(chats, req.params.id, req.body as B, reply);
      } catch (err) {
        if (err instanceof ChatNotFoundError) throw refuse(404, 'not found');
        throw err;
      }
    });
  };

  chatRoute<undefined>('stop', async (c, id) => {
    if (c.find(id) === undefined) {
      // Not on this host: the owner may be elsewhere. A full id only; a prefix cannot be resolved without its chat list.
      try {
        await deps.stopRemoteChat({ sourceChatId: 'cli', targetChatId: id });
        return { ok: true };
      } catch (err) {
        const failure = relayFailure(err);
        throw failure.status === 404 ? refuse(404, 'not found', err) : failure;
      }
    }
    await stopOrRefuse(c, id);
    return { ok: true };
  });

  // `resumed: false` means nothing was parked, so the caller can say so.
  chatRoute<undefined>('resume-now', async (c, id) => ({ ok: true, resumed: c.resumeNow(id) }));

  // `continued: false` means the chat had not failed.
  chatRoute<undefined>('continue-turn', async (c, id) => ({
    ok: true,
    continued: await c.continueTurn(id),
  }));

  // Body `{archived?: boolean}`, default true.
  chatRoute<{ archived?: boolean } | undefined>('archive', async (c, id, body, reply) => {
    const archived = body?.archived ?? true;
    if (c.find(id) === undefined) {
      // Not on this machine: the server knows the owner and forwards. A full id only.
      try {
        const ans = await deps.serverApi({
          method: 'POST',
          path: `/api/chats/${encodeURIComponent(id)}/archive`,
          body: { archived },
        });
        return reply.code(ans.status).send(ans.body ?? '');
      } catch (err) {
        throw linkFailure(err, 500);
      }
    }
    await c.archive(id, archived);
    return { ok: true };
  });

  // Body `{model: string}`. A refused change (unknown model, no catalogue) is a
  // 400 with the host's code and leaves the chat on the model it had.
  chatRoute<{ model?: unknown } | undefined>('model', async (c, id, body) => {
    const model = body?.model;
    if (typeof model !== 'string' || model.length === 0) throw refuse(400, 'model is required');
    try {
      await c.setModel(id, model);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'unknown_model' || code === 'no_model_catalogue') throw refuse(400, code, err);
      throw err;
    }
    return { ok: true, chatId: c.find(id), model };
  });

  // Body `{disabled?: boolean}`, default true.
  chatRoute<{ disabled?: boolean } | undefined>('disable', async (c, id, body) => {
    await c.disable(id, body?.disabled ?? true);
    return { ok: true };
  });

  // Body `{snoozedUntil: number | null}`: an absolute ms epoch, or null to
  // unsnooze. A past timestamp is a 400; the caller is never given "now".
  chatRoute<{ snoozedUntil?: number | null } | undefined>('snooze', async (c, id, body) => {
    const snoozedUntil = body?.snoozedUntil;
    if (snoozedUntil === undefined) {
      throw refuse(400, 'snoozedUntil is required (number ms epoch or null)');
    }
    try {
      await c.snooze(id, snoozedUntil);
    } catch (err) {
      if (err instanceof ChatNotFoundError) throw err;
      throw refuse(400, (err as Error).message);
    }
    return { ok: true };
  });

  app.get('/list', async () => ({ chats: daemon.listAll().filter((c) => !c.subagent) }));

  app.post('/spawn-chat', async (req) => {
    const body = parseCli(SpawnBody, req.body);
    const preferredAccountId = spawnAccount(deps.heldAccounts, body);
    try {
      return { chatId: await daemon.spawner.spawn(spawnOptions(body, preferredAccountId)) };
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
    try {
      await stopOrRefuse(chats, chatId);
      return { ok: true };
    } catch (err) {
      if (err instanceof ChatNotFoundError) throw refuse(404, 'chat_not_found', err);
      throw err;
    }
  });

  // Removes meta.json entries for chats Claude Code has lost (`patch host clean`).
  app.post('/clean', async () => daemon.cleanup.cleanStaleChats());

  // The entries under a chat's pinned folder, for the surfaces' file-browser tree.
  app.get<{ Params: { chatId: string }; Querystring: { path?: string } }>(
    '/internal/files/:chatId',
    async (req) => {
      const state = daemon.chatState.get(req.params.chatId);
      if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${req.params.chatId}`);
      const rel = (req.query?.path ?? '').replace(/^\/+/, '');
      return { path: rel, entries: listChatFolder(state.folder, rel) };
    },
  );
}
