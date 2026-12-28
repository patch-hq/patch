import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { resolveAccountRef } from '../accountsClient.js';
import type { SpawnChatOptions } from '../sendOptions.js';
import type { CrossChatDeps } from './crossChat.js';
import { chatLink, type SensitiveUse } from '@patch/wire';
import { spawn, type SpawnBody } from '@patch/wire/control';
import { RemoteRelayError } from '../remote-relay.js';
import { startUnder } from '../chat/confinement.js';
import { ChatNotFoundError, FolderNotFoundError } from '../chat/errors.js';
import { unmoved, type PinnedFolder } from '../permission/folder.js';
import type { Daemon } from '../chatRunner.js';
import { callerId, callerOf } from './caller.js';
import { Refusal, RemoteSpawnError, refuse, relayedStatus } from './errors.js';
import { asks, type RouteKit } from './kit.js';

type SpawnInput = z.infer<typeof SpawnBody>;

/** The account id a spawn named by id or label, or a 400 when this host does not hold it. */
export function spawnAccount(
  heldAccounts: CrossChatDeps['heldAccounts'],
  { account, model }: Pick<SpawnInput, 'account' | 'model'>,
): string | undefined {
  if (account === undefined) return undefined;
  try {
    return resolveAccountRef(account, heldAccounts(model));
  } catch (err) {
    throw refuse(400, 'account_not_found', err);
  }
}

/** A spawn as the caller may ask for it: the chat it runs as, and what that needs. */
export interface SpawnStart {
  start: Pick<SpawnChatOptions, 'folder' | 'permissionMode' | 'spawnedByChatId' | 'disabledTools'>;
  needs: SensitiveUse[];
  /** Absent from a person's terminal and for a folder on another computer. */
  pinned?: PinnedFolder;
}

/**
 * What the caller starts on `hostId`: what the body says from a person's own terminal, and from a chat
 * the folder and mode it starts under, the tools it has switched off, and that it started it.
 * A `FolderNotFoundError` is thrown as it is, for the route to answer as it does the spawner's.
 */
export function spawnStart(
  daemon: Pick<Daemon, 'chatState' | 'hostId'>,
  req: FastifyRequest,
  body: Pick<
    SpawnInput,
    'folder' | 'permissionMode' | 'hidden' | 'name' | 'prompt' | 'goal' | 'model'
  >,
  preferredAccountId: string | undefined,
  hostId: string = daemon.hostId,
): SpawnStart {
  const caller = callerOf(req);
  if (caller.kind === 'host') {
    const { folder, permissionMode } = body;
    return {
      start: { folder, ...(permissionMode !== undefined ? { permissionMode } : {}) },
      needs: [],
    };
  }
  const { folder, pinned, permissionMode, disallowedTools, needs } = startUnder(
    daemon.chatState.require(caller.chatId),
    {
      ...body,
      preferredAccountId,
      kind: 'chat',
      ...(hostId !== daemon.hostId ? { computer: hostId } : {}),
    },
  );
  return {
    start: {
      folder,
      permissionMode,
      spawnedByChatId: caller.chatId,
      ...(disallowedTools.length > 0 ? { disabledTools: disallowedTools } : {}),
    },
    needs,
    ...(pinned !== undefined ? { pinned } : {}),
  };
}

/** What a spawn request asks of the spawner; `extra` carries what only some callers pass. */
export function spawnOptions(
  body: SpawnInput,
  preferredAccountId: string | undefined,
  extra: Partial<SpawnChatOptions> = {},
): SpawnChatOptions {
  return {
    folder: body.folder,
    ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
    ...(body.model !== undefined ? { model: body.model } : {}),
    ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
    ...extra,
  };
}

type SpawnDeps = Pick<CrossChatDeps, 'daemon' | 'heldAccounts' | 'spawnViaServer'>;

/** The status a spawn's refusal is answered with, where it is not `relayedStatus`: a missing folder or catalogue is the caller's to fix, an unreachable host is a conflict. */
const SPAWN_REFUSAL_STATUS: Record<string, number> = {
  folder_not_found: 404,
  no_model_catalogue: 409,
  host_not_registered: 409,
  goal_failed: 500,
};

function spawnFailure(err: unknown): Refusal {
  if (err instanceof Refusal) return err;
  const code =
    err instanceof RemoteSpawnError || err instanceof RemoteRelayError
      ? err.code
      : err instanceof FolderNotFoundError
        ? 'folder_not_found'
        : err instanceof ChatNotFoundError
          ? 'chat_not_found'
          : 'sdk_error';
  return refuse(SPAWN_REFUSAL_STATUS[code] ?? relayedStatus(code), code, err);
}

export function registerSpawnTool(app: FastifyInstance, kit: RouteKit, deps: SpawnDeps): void {
  const { daemon } = deps;
  kit.route(
    app,
    spawn,
    asks(({ body: input, req }) => {
      const { host, model, prompt, name, hidden, goal } = input;
      const hostId = host ?? daemon.hostId;
      const sourceChatId = callerId(req);
      try {
        const preferredAccountId = spawnAccount(deps.heldAccounts, input);
        const { start, needs, pinned } = spawnStart(daemon, req, input, preferredAccountId, hostId);
        kit.limit(`spawn:${sourceChatId}`);
        const { permissionMode } = start;
        const chat = {
          host: hostId,
          sourceChatId,
          folder: start.folder,
          ...(model !== undefined ? { model } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(name !== undefined ? { name } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
          ...(start.disabledTools !== undefined ? { disabledTools: start.disabledTools } : {}),
          ...(hidden === true ? { hidden } : {}),
          ...(goal !== undefined ? { goal } : {}),
        };
        return {
          uses: needs,
          value: { chat, pinned },
          run: async () => {
            try {
              const created = await deps.spawnViaServer({
                ...chat,
                ...(pinned !== undefined ? { folder: unmoved(pinned) } : {}),
              });
              return { chatId: created.chatId, host: hostId, link: chatLink(created.chatId) };
            } catch (err) {
              throw spawnFailure(err);
            }
          },
        };
      } catch (err) {
        throw spawnFailure(err);
      }
    }),
  );
}
