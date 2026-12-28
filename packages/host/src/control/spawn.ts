import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { resolveAccountRef } from '../accountsClient.js';
import type { SpawnChatOptions } from '../sendOptions.js';
import type { CrossChatDeps } from './crossChat.js';
import { chatLink } from '@patch/wire';
import { spawn, type SpawnBody } from '@patch/wire/control';
import { RemoteRelayError } from '../remote-relay.js';
import { startUnder } from '../chat/confinement.js';
import { FolderNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import { callerId, callerOf } from './caller.js';
import { Refusal, RemoteSpawnError, chatFailure, refuse, relayedStatus } from './errors.js';
import type { RouteKit } from './kit.js';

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

/**
 * What the caller changes about the spawn it asks for on `hostId`: nothing from a person's own
 * terminal, and from a chat the folder and mode it may start under, the tools it has switched off,
 * and that it started it.
 * A `FolderNotFoundError` is thrown as it is, for the route to answer as it does the spawner's.
 */
export function spawnStart(
  daemon: Pick<Daemon, 'chatState' | 'delegates' | 'opts' | 'hostId'>,
  req: FastifyRequest,
  body: Pick<SpawnInput, 'folder' | 'permissionMode' | 'hidden'>,
  hostId: string = daemon.hostId,
):
  | Pick<SpawnChatOptions, 'folder' | 'permissionMode' | 'spawnedByChatId' | 'disabledTools'>
  | Record<string, never> {
  const caller = callerOf(req);
  if (caller.kind === 'host') return {};
  if (daemon.delegates.isDelegate(caller.chatId)) {
    throw refuse(
      403,
      'forbidden',
      'An agent cannot start agents or chats; only a chat the user is in can.',
    );
  }
  try {
    const { folder, permissionMode, disallowedTools } = startUnder(
      'patch_spawn',
      daemon.chatState.require(caller.chatId),
      { ...body, onAnotherHost: hostId !== daemon.hostId },
      daemon.opts.agentsControlChats(),
    );
    return {
      folder,
      permissionMode,
      spawnedByChatId: caller.chatId,
      ...(disallowedTools.length > 0 ? { disabledTools: disallowedTools } : {}),
    };
  } catch (err) {
    throw err instanceof FolderNotFoundError ? err : chatFailure(err);
  }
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

export function registerSpawnTool(app: FastifyInstance, kit: RouteKit, deps: SpawnDeps): void {
  const { daemon } = deps;
  kit.route(app, spawn, async ({ body: input, req }) => {
    const { host, model, prompt, name, hidden, goal } = input;
    const hostId = host ?? daemon.hostId;
    const sourceChatId = callerId(req);
    try {
      const start = spawnStart(daemon, req, input, hostId);
      const { folder, permissionMode } = { ...input, ...start };
      kit.limit(`spawn:${sourceChatId}`);
      const preferredAccountId = spawnAccount(deps.heldAccounts, input);
      const created = await deps.spawnViaServer({
        host: hostId,
        sourceChatId,
        folder,
        ...(model !== undefined ? { model } : {}),
        ...(prompt !== undefined ? { prompt } : {}),
        ...(name !== undefined ? { name } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
        ...(start.disabledTools !== undefined ? { disabledTools: start.disabledTools } : {}),
        ...(hidden === true ? { hidden } : {}),
        ...(goal !== undefined ? { goal } : {}),
      });
      return { chatId: created.chatId, host: hostId, link: chatLink(created.chatId) };
    } catch (err) {
      if (err instanceof Refusal) throw err;
      const code =
        err instanceof RemoteSpawnError || err instanceof RemoteRelayError
          ? err.code
          : err instanceof FolderNotFoundError
            ? 'folder_not_found'
            : 'sdk_error';
      throw refuse(SPAWN_REFUSAL_STATUS[code] ?? relayedStatus(code), code, err);
    }
  });
}
