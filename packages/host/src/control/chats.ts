import { readdirSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { resolveAccountRef, type ServerApiRpc } from '../accountsClient.js';
import { ChatNotFoundError, FolderNotFoundError, NoModelCatalogueError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import { expandHome } from '../expandHome.js';
import { createChatCommands } from '../link/chatCommands.js';
import type { SpawnChatOptions } from '../sendOptions.js';
import {
  INTERRUPT_UNSUPPORTED,
  Refusal,
  linkFailure,
  parseCli,
  refuse,
  relayFailure,
} from './errors.js';
import { SpawnBody, type CrossChatDeps } from './crossChat.js';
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

export function registerChats(app: FastifyInstance, _kit: RouteKit, deps: ChatsDeps): void {
  const { daemon } = deps;
  // GET /chats/unreadable — chats this host could not load at all (their
  // meta.json failed to read or parse), for `patch doctor`. Only this host can
  // know, so it is answered here. It is NOT a chat listing: every list of chats
  // and their status comes from the server (`/internal/chats`, spec/12 § Chat
  // status), never from this host's own view.
  app.get('/chats/unreadable', async () => {
    return { unreadable: daemon.unreadableChats() };
  });

  // GET /chats/folders?path=<partial> — host-mediated folder discovery for
  // the CLI's interactive picker and `--folder` tab-completion (spec/13: "Lists
  // recent folders on the host machine"; "Tab-completion for --folder is
  // host-mediated — the CLI asks the host what's there"). The listing is
  // sourced from THIS (host) box's filesystem, independent of where the CLI
  // runs. Returns:
  //   recents     — distinct folders of the host's known chats (most-recent
  //                 first), the picker's default list.
  //   completions — when `path` is given, the immediate subdirectories of the
  //                 host-side directory that start with the partial leaf, as
  //                 absolute paths (the candidate set for shell completion).
  app.get<{ Querystring: { path?: string } }>('/chats/folders', async (req) => {
    // Recent folders from the host's chat roster, most-recent first, deduped.
    // Excludes patch_delegate subagents (spec/02 § Background work).
    const chats = daemon.listAll().filter((c) => !c.subagent) as Array<{
      folder?: string;
      lastUpdated?: number;
    }>;
    const seen = new Set<string>();
    const recents: string[] = [];
    for (const c of [...chats].sort((a, b) => (b.lastUpdated ?? 0) - (a.lastUpdated ?? 0))) {
      if (c.folder && !seen.has(c.folder)) {
        seen.add(c.folder);
        recents.push(c.folder);
      }
    }

    let completions: string[] = [];
    const partial = req.query?.path;
    if (partial !== undefined && partial.length > 0) {
      // Split into the parent directory to scan and the leaf prefix to match.
      const abs = resolve(expandHome(partial));
      const endsWithSep = partial.endsWith('/');
      const dirToScan = endsWithSep ? abs : resolve(abs, '..');
      const leaf = endsWithSep ? '' : abs.slice(abs.lastIndexOf(sep) + 1);
      try {
        completions = readdirSync(dirToScan, { withFileTypes: true })
          .filter((d) => d.isDirectory() && d.name.startsWith(leaf))
          .map((d) => join(dirToScan, d.name));
      } catch {
        // Non-existent parent dir → no candidates (NOT an error; the user may
        // still be typing). The folder-existence guard lives on spawn.
        completions = [];
      }
    }

    return { recents, completions };
  });

  // `:id` accepts the full chatId or a unique prefix of one (spec/17-cli.md:
  // "`<id>` accepts the full ULID or a unique prefix") — resolved via
  // `chatState.resolve` before use on every route below.
  // `patch chats get`: the chat's entry and status as the server holds them
  // (read like patch_peek, only the chat_state kept), for a chat on any host.
  // A prefix of one of this host's own chats is resolved here first.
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

  // Chat commands are the same ones the server link runs; this layer owns auth,
  // body defaults, forwarding to the owning host, and the status mapping.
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
      // Not on this host: the owning one may be elsewhere. A full id only —
      // a prefix cannot be resolved without the owner's chat list.
      try {
        await deps.stopRemoteChat({ sourceChatId: 'cli', targetChatId: id });
        return { ok: true };
      } catch (err) {
        const failure = relayFailure(err);
        throw failure.status === 404 ? refuse(404, 'not found', err) : failure;
      }
    }
    if (!(await c.stop(id, { by: 'other' }))) throw new Refusal(409, INTERRUPT_UNSUPPORTED);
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

  // GET /list — active chats.
  app.get('/list', async () => {
    return { chats: daemon.listAll().filter((c) => !c.subagent) };
  });

  // POST /spawn-chat — spawn a new chat in a folder.
  app.post('/spawn-chat', async (req) => {
    const body = parseCli(SpawnBody, req.body);
    let preferredAccountId: string | undefined;
    if (body.account !== undefined) {
      try {
        preferredAccountId = resolveAccountRef(body.account, deps.heldAccounts(body.model));
      } catch (err) {
        throw refuse(400, 'account_not_found', err);
      }
    }
    const spawnReq: SpawnChatOptions = {
      folder: body.folder,
      ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
      ...(body.model !== undefined ? { model: body.model } : {}),
      ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
    };
    try {
      const chatId = await daemon.spawner.spawn(spawnReq);
      return { chatId };
    } catch (err) {
      if (err instanceof FolderNotFoundError) throw refuse(400, 'folder_not_found', err);
      // spec/04 § Spawn — this host has never read a model catalogue, so a
      // spawn naming no model has nothing to take. Said out loud with the code
      // the wire contract names; NEVER a 500, and never a guessed model id.
      if (err instanceof NoModelCatalogueError) throw refuse(409, err.code, err);
      throw err;
    }
  });

  // POST /stop-chat — stop a tracked chat ({chatId} body).
  app.post('/stop-chat', async (req) => {
    const { chatId } = parseCli(ChatIdBody, req.body);
    try {
      if (!(await chats.stop(chatId, { by: 'other' }))) {
        throw new Refusal(409, INTERRUPT_UNSUPPORTED);
      }
      return { ok: true };
    } catch (err) {
      if (err instanceof ChatNotFoundError) throw refuse(404, 'chat_not_found', err);
      throw err;
    }
  });

  // POST /clean — remove meta.json entries for chats Claude Code has lost
  // (spec/02-host.md ## CLI: `patch host clean`). Auth-gated like the
  // other local-CLI control endpoints. Returns { removed: chatId[] }.
  app.post('/clean', async () => {
    return daemon.cleanup.cleanStaleChats();
  });

  // Group 19: /internal/files/:chatId?path=<rel> — list directory entries
  // under the chat's pinned folder. Sandbox: any traversal escape returns
  // 400. Read-only; surfaces use this for the file-browser tree.
  app.get<{ Params: { chatId: string }; Querystring: { path?: string } }>(
    '/internal/files/:chatId',
    async (req) => {
      const state = daemon.chatState.get(req.params.chatId);
      if (!state) {
        throw refuse(404, 'chat_not_found', `chat not found: ${req.params.chatId}`);
      }
      const root = resolve(state.folder);
      const rel = (req.query?.path ?? '').replace(/^\/+/, '');
      // Strict traversal check.
      const target = resolve(join(root, rel));
      if (target !== root && !target.startsWith(root + sep)) {
        throw refuse(400, 'path_escape', 'path escapes the chat folder');
      }
      let entries: { name: string; type: 'file' | 'dir'; size?: number }[];
      try {
        const dirents = readdirSync(target, { withFileTypes: true });
        // Dotfiles ARE listed — see the matching comment in index.ts's
        // handleFilesRequest, the primary path for this same file-browser tree.
        entries = dirents.map((d) => {
          if (d.isDirectory()) return { name: d.name, type: 'dir' as const };
          const full = join(target, d.name);
          const size = statSync(full).size;
          return { name: d.name, type: 'file' as const, size };
        });
      } catch (err) {
        throw refuse(404, 'not_found', err);
      }
      return { path: rel, entries };
    },
  );
}
