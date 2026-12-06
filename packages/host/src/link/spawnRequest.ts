import {
  providerDescriptor,
  providerForModel,
  type ChatErrorCode,
  type HostAccountEvent,
  type PatchSendToEvent,
  type PatchSpawnEvent,
  type PatchStopEvent,
  type WireEvent,
} from '@patch/wire';
import type { Logger } from 'pino';
import { ChatNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import { describeSpawnFailure } from '../remote-spawn.js';
import { HARNESS_TRAITS } from '../harnesses.js';
import { chatErrorFrame } from './chatCommands.js';
import type { Sender } from './router.js';

export interface SpawnServices {
  daemon: Daemon;
  logger: Logger;
  buildAccountReport: (activeOverride?: { connected: boolean }) => HostAccountEvent;
  /** The shared account ids this host holds for a model's backend, read now. */
  heldAccounts: (model: string | undefined) => string[];
}

type SpawnRequest = Extract<WireEvent, { type: 'chat.spawn_request' }>;

/**
 * A surface's `chat.spawn_request`. A host that cannot run the first turn
 * refuses before the chat exists, so the refusal reaches the run log as a
 * dispatch error rather than as a chat that never ran.
 */
export async function handleSpawnRequest(
  event: SpawnRequest,
  { daemon, logger, buildAccountReport, heldAccounts }: SpawnServices,
  sender: Sender,
): Promise<void> {
  const op = event.type;
  const chatId = event.chatId ?? 'pending-spawn';
  const refuse = (code: ChatErrorCode, message: string): void =>
    sender(chatErrorFrame(chatId, code, message));
  // Read again rather than trusting the boot-time snapshot: a sign-in since
  // boot is picked up without a restart. The host picks the key; a spawn cannot name one.
  const auth = await daemon.backendCredential(event.model, event.preferredAccountId);
  // No account may run it, or the one named is on another host: said in those
  // words, and the host is not reported as signed out.
  if (!auth.ok && auth.code !== undefined && auth.limit === undefined) {
    logger.warn({ op, folder: event.folder, reason: auth.reason }, 'chat.spawn_request refused');
    refuse(auth.code, auth.reason);
    return;
  }
  // An account at its cap is not a missing credential: the chat is made and its
  // first turn pauses on the cap like any other.
  if (!auth.ok && auth.limit === undefined) {
    const provider = providerDescriptor(providerForModel(event.model));
    const host = daemon.hostId;
    sender({
      type: 'host.unauthenticated',
      hostId: host,
      backendId: provider.backendId,
      reason: auth.reason,
    });
    // The refusal means the host could not produce a usable key at all, so the
    // host is disconnected, not one row of it; correct the boot-time self-report.
    sender(
      HARNESS_TRAITS[providerForModel(event.model)].buildsAccountReport
        ? buildAccountReport({ connected: false })
        : {
            type: 'host.account',
            hostId: host,
            backendId: provider.backendId,
            connected: false,
            accountEmail: null,
          },
    );
    logger.error(
      { op, folder: event.folder, reason: auth.reason },
      'chat.spawn_request refused: no backend credential on this host',
    );
    // Short and actionable: it lands in a toast, so the provider's raw reason goes to the log.
    refuse(
      provider.loginRequiredCode as ChatErrorCode,
      provider.accountsKey === null
        ? auth.reason
        : `${host} isn't signed in to ${provider.label}. Sign in from Settings → Hosts.`,
    );
    return;
  }
  // A preference this host does not hold is refused, never ignored: a setting
  // that quietly meant nothing would lie.
  if (event.preferredAccountId !== undefined) {
    const held = heldAccounts(event.model);
    if (!held.includes(event.preferredAccountId)) {
      const problem = `preferred account ${event.preferredAccountId} is not one of ${daemon.hostId}'s ${providerDescriptor(providerForModel(event.model)).label} accounts (holds: ${held.join(', ') || 'none'})`;
      logger.error({ op, folder: event.folder }, `chat.spawn_request refused: ${problem}`);
      refuse('account_not_found', problem);
      return;
    }
  }
  const spawnedChatId = await daemon.spawner.spawn({
    folder: event.folder,
    ...(event.prompt !== undefined ? { prompt: event.prompt } : {}),
    ...(event.name !== undefined ? { name: event.name } : {}),
    ...(event.chatId !== undefined ? { chatId: event.chatId } : {}),
    ...(event.localId !== undefined ? { localId: event.localId } : {}),
    // `archived` is what a server that predates the rename sends for hiding the run.
    ...(event.hidden === true || event.archived === true ? { hidden: true } : {}),
    ...(event.model !== undefined ? { model: event.model } : {}),
    ...(event.permissionMode !== undefined ? { permissionMode: event.permissionMode } : {}),
    ...(event.preferredAccountId !== undefined
      ? { preferredAccountId: event.preferredAccountId }
      : {}),
  });
  // A job's spawn/continue action can set the goal and arm a loop at creation, before the first turn.
  if (event.goal !== undefined) {
    await daemon.goals.setGoal(spawnedChatId, event.goal).catch((err: unknown) => {
      logger.warn({ op, chatId: spawnedChatId, err }, 'chat.spawn_request: setGoal failed');
    });
  }
  if (event.loop !== undefined) {
    try {
      daemon.wakes.schedule(spawnedChatId, {
        message: event.loop.message,
        every: event.loop.every,
      });
    } catch (err) {
      logger.error({ op, chatId: spawnedChatId, err }, 'chat.spawn_request: loop failed');
    }
  }
}

/**
 * Another host's agent asked for a chat here. The outcome goes back to the
 * caller either way: a refusal that only reached this log would leave the
 * calling agent believing the chat exists.
 */
export function handleCrossHostSpawn(
  event: PatchSpawnEvent,
  { daemon, logger, heldAccounts }: SpawnServices,
  sender: Sender,
): void {
  const { requestId, sourceChatId, folder } = event;
  const answer = (outcome: object): void => {
    if (requestId === undefined) return;
    sender({
      type: 'patch.spawn.response',
      requestId,
      sourceChatId,
      hostId: daemon.hostId,
      folder,
      ...outcome,
    } as WireEvent);
  };
  if (
    event.preferredAccountId !== undefined &&
    !heldAccounts(event.model).includes(event.preferredAccountId)
  ) {
    const message = `account ${event.preferredAccountId} is not one of ${daemon.hostId}'s accounts for this backend`;
    logger.error({ sourceChatId }, `cross-host patch.spawn: ${message}`);
    answer({ ok: false, error: { code: 'account_not_found', message } });
    return;
  }
  daemon.spawner
    .spawn({
      folder,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.prompt !== '' ? { prompt: event.prompt } : {}),
      ...(event.preferredAccountId !== undefined
        ? { preferredAccountId: event.preferredAccountId }
        : {}),
      spawnedByChatId: sourceChatId,
    })
    .then((chatId) => {
      logger.info({ chatId, sourceChatId, folder }, 'cross-host patch.spawn created a chat here');
      answer({ ok: true, chatId });
    })
    .catch((err: unknown) => {
      const failure = describeSpawnFailure(err);
      logger.error({ err: failure.message, sourceChatId }, 'cross-host patch.spawn failed');
      answer({ ok: false, error: failure });
    });
}

/** Cross-host `patch_send_to`. No requestId is a same-host audit record: nothing to deliver or answer. */
export function handleCrossHostSendTo(
  event: PatchSendToEvent,
  { daemon }: SpawnServices,
  sender: Sender,
): void {
  const { requestId, sourceChatId, targetChatId } = event;
  if (requestId === undefined) return;
  const answer = (outcome: object): void =>
    sender({
      type: 'patch.send_to.response',
      requestId,
      sourceChatId,
      targetChatId,
      ...outcome,
    } as WireEvent);
  daemon.admission
    .submitInput({
      chatId: targetChatId,
      message: event.message,
      localId: event.localId,
      ...(event.voicePrefix !== undefined ? { voicePrefix: event.voicePrefix } : {}),
      origin: 'machine',
      // The origin host already decided whether its caller was visible. Absent
      // (an older sender) must not default to reveal: an unknown caller stays hidden.
      fromAgent: event.revealTarget === true,
    })
    .then(() => answer({ ok: true }))
    .catch((err: unknown) =>
      answer({
        ok: false,
        error: {
          code: err instanceof ChatNotFoundError ? 'chat_not_found' : 'sdk_error',
          message: err instanceof Error ? err.message : String(err),
        },
      }),
    );
}

/** Cross-host `patch_stop`. No requestId is a same-host audit record. */
export function handleCrossHostStop(
  event: PatchStopEvent,
  { daemon }: SpawnServices,
  sender: Sender,
): void {
  const { requestId, sourceChatId, targetChatId } = event;
  if (requestId === undefined) return;
  const answer = (error?: { code: 'chat_not_found' | 'sdk_error'; message: string }): void =>
    sender({
      type: 'patch.stop.response',
      requestId,
      sourceChatId,
      targetChatId,
      ok: error === undefined,
      ...(error ? { error } : {}),
    });
  if (!daemon.chatState.has(targetChatId)) {
    answer({ code: 'chat_not_found', message: `no such chat: ${targetChatId}` });
    return;
  }
  daemon
    .stopChat(targetChatId, 'other')
    .then(() => answer())
    .catch((err: unknown) =>
      answer({ code: 'sdk_error', message: err instanceof Error ? err.message : String(err) }),
    );
}
