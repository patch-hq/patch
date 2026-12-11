import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveAccountRef } from '../accountsClient.js';
import { FolderNotFoundError, NoModelCatalogueError } from '../chat/errors.js';
import { SpawnGoalError } from '../chat/spawner.js';
import type { SpawnChatOptions } from '../sendOptions.js';
import type { CrossChatDeps } from './crossChat.js';
import { RemoteSpawnError, parse, refuse } from './errors.js';
import type { LogFields, RouteKit } from './kit.js';

export const SpawnBody = z
  .object({
    folder: z.string().min(1),
    /** The host to create the chat on; omitted means this host, another is reached through the server. */
    host: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    /** Goal to arm on the new chat; same-host spawns only. */
    goal: z.string().min(1).optional(),
    callerChatId: z.string().min(1).optional(),
    /** The stored account the chat starts on: its id or its label. Refused if not held. */
    account: z.string().min(1).optional(),
    /** Spawn into Hidden; same-machine spawns only. */
    hidden: z.boolean().optional(),
    model: z.string().min(1).optional(),
    permissionMode: z
      .enum(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan'])
      .optional(),
  })
  .strict();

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

type SpawnDeps = Pick<
  CrossChatDeps,
  'daemon' | 'emitWire' | 'heldAccounts' | 'isHostOnline' | 'spawnOnRemoteHost'
>;

async function spawnRemote(deps: SpawnDeps, input: SpawnInput, preferredAccountId?: string) {
  const { host, folder, callerChatId, model, prompt, hidden, goal } = input;
  if (host === undefined) throw new Error('spawnRemote needs a host');
  if (hidden === true) {
    throw refuse(
      400,
      'hidden_remote_unsupported',
      `patch_spawn: hidden can only be set on a chat created on this machine, not on ${host}. No chat was created.`,
    );
  }
  if (goal !== undefined) {
    throw refuse(
      400,
      'goal_remote_unsupported',
      `patch_spawn: a goal can only be set on a chat created on this host, not on ${host}. No chat was created.`,
    );
  }
  if (!callerChatId) throw refuse(400, 'invalid_input', 'a cross-host spawn needs a calling chat');
  // Refused inside the turn rather than buffered, so the agent decides what to do about a host that is down.
  if (!deps.isHostOnline(host)) {
    throw refuse(409, 'host_offline', `patch_spawn: host ${host} is not online`);
  }
  // The named host answers with its own outcome: a spawn it refused must not read as success.
  try {
    const remote = await deps.spawnOnRemoteHost({
      host,
      sourceChatId: callerChatId,
      folder,
      ...(model !== undefined ? { model } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
    });
    return {
      host,
      folder,
      created: 'remote' as const,
      ...(remote.chatId !== undefined ? { chatId: remote.chatId } : {}),
    };
  } catch (err) {
    const code = err instanceof RemoteSpawnError ? err.code : 'sdk_error';
    throw refuse(
      code === 'folder_not_found' ? 404 : code === 'no_model_catalogue' ? 409 : 502,
      code,
      err,
    );
  }
}

async function spawnLocal(
  deps: SpawnDeps,
  input: SpawnInput,
  preferredAccountId: string | undefined,
  entry: LogFields,
) {
  const { daemon } = deps;
  const { folder, callerChatId, model, prompt, hidden, goal } = input;
  let chatId: string;
  try {
    chatId = await daemon.spawner.spawnWithGoal(
      spawnOptions(input, preferredAccountId, {
        ...(hidden === true ? { hidden: true } : {}),
        ...(callerChatId !== undefined ? { spawnedByChatId: callerChatId } : {}),
      }),
      goal,
    );
  } catch (err) {
    if (err instanceof SpawnGoalError) {
      entry.targetChatId = err.chatId;
      throw refuse(
        500,
        'goal_failed',
        `patch_spawn created chat ${err.chatId} but setting its goal failed: ${err.message}`,
      );
    }
    // A host with no model catalogue is its own answer: folding it into `sdk_error`
    // would tell the agent to retry the same model-less spawn for ever.
    if (err instanceof FolderNotFoundError) throw refuse(404, 'folder_not_found', err);
    if (err instanceof NoModelCatalogueError) throw refuse(409, 'no_model_catalogue', err);
    throw refuse(500, 'sdk_error', err);
  }
  entry.targetChatId = chatId;
  if (callerChatId) {
    deps.emitWire({
      type: 'patch.spawn',
      sourceChatId: callerChatId,
      hostId: daemon.hostId,
      folder,
      ...(model !== undefined ? { model } : {}),
      prompt: prompt ?? '',
    });
  }
  return { chatId, host: daemon.hostId };
}

export function registerSpawnTool(app: FastifyInstance, kit: RouteKit, deps: SpawnDeps): void {
  const { daemon } = deps;
  app.post('/internal/spawn', async (req) => {
    const input = parse(SpawnBody, req.body);
    const { callerChatId, host } = input;
    if (callerChatId !== undefined && daemon.delegates.isDelegate(callerChatId)) {
      throw refuse(
        403,
        'forbidden',
        'An agent cannot start agents or chats; only a chat the user is in can.',
      );
    }
    return kit.logged({ tool: 'patch_spawn', callerChatId }, async (entry) => {
      kit.limit(`spawn:${callerChatId ?? 'anonymous'}`);
      const preferredAccountId = spawnAccount(deps.heldAccounts, input);
      if (host !== undefined && host !== daemon.hostId) {
        const answer = await spawnRemote(deps, input, preferredAccountId);
        entry.targetChatId = answer.chatId;
        return answer;
      }
      return spawnLocal(deps, input, preferredAccountId, entry);
    });
  });
}
