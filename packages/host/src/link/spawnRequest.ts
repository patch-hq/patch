import {
  providerDescriptor,
  providerForModel,
  type ChatErrorCode,
  type HostAccountEvent,
  type PatchSendToEvent,
  type PatchSnoozeEvent,
  type PatchSpawnEvent,
  type PatchStopEvent,
  type WireEvent,
} from '@patch/wire';
import { isRestrictedSource } from '../chat/restriction.js';
import type { Logger } from 'pino';
import { ChatNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import { describeSpawnFailure } from '../remote-spawn.js';
import { HARNESS_TRAITS } from '../harnesses.js';
import { INTERRUPT_UNSUPPORTED } from '../control/errors.js';
import { chatErrorFrame, createChatCommands, submitWithGoal } from './chatCommands.js';
import type { Sender } from './router.js';
import { chatInputToSendOptions } from '../sendOptions.js';

export interface SpawnServices {
  daemon: Daemon;
  logger: Logger;
  buildAccountReport: (activeOverride?: { connected: boolean }) => HostAccountEvent;
  /** The shared account ids this host holds for a model's backend, read now. */
  heldAccounts: (model: string | undefined) => string[];
}

type SpawnRequest = Extract<WireEvent, { type: 'chat.spawn_request' }>;

/** A surface's `chat.spawn_request`; a host that cannot run the first turn refuses before the chat exists. */
export async function handleSpawnRequest(
  event: SpawnRequest,
  { daemon, logger, buildAccountReport, heldAccounts }: SpawnServices,
  sender: Sender,
): Promise<void> {
  const op = event.type;
  const chatId = event.chatId ?? 'pending-spawn';
  const refuse = (code: ChatErrorCode, message: string): void =>
    sender(chatErrorFrame(chatId, code, message));
  // Re-read per spawn so a sign-in since boot is picked up; the host picks the key.
  const auth = await daemon.backendCredential(event.model, event.preferredAccountId);
  // No usable account, or the named one is on another host: said so, host not reported signed out.
  if (!auth.ok && auth.code !== undefined && auth.limit === undefined) {
    logger.warn({ op, folder: event.folder, reason: auth.reason }, 'chat.spawn_request refused');
    refuse(auth.code, auth.reason);
    return;
  }
  // A server that has not answered says nothing of the credential: the turn waits for it.
  // An account at its cap is not a missing credential.
  if (!auth.ok && auth.limit === undefined && !auth.unanswered) {
    const provider = providerDescriptor(providerForModel(event.model));
    const host = daemon.hostId;
    sender({
      type: 'host.unauthenticated',
      hostId: host,
      backendId: provider.backendId,
      reason: auth.reason,
    });
    // No usable key at all: the host is disconnected; correct the boot-time report.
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
  // A preference this host does not hold is refused.
  if (event.preferredAccountId !== undefined) {
    const held = heldAccounts(event.model);
    if (!held.includes(event.preferredAccountId)) {
      const problem = `preferred account ${event.preferredAccountId} is not one of ${daemon.hostId}'s ${providerDescriptor(providerForModel(event.model)).label} accounts (holds: ${held.join(', ') || 'none'})`;
      logger.error({ op, folder: event.folder }, `chat.spawn_request refused: ${problem}`);
      refuse('account_not_found', problem);
      return;
    }
  }
  // A job's spawn/continue action can set the goal and arm a loop at creation, before the first turn.
  await daemon.spawner.spawn(
    {
      folder: event.folder,
      ...(event.prompt !== undefined ? { prompt: event.prompt } : {}),
      ...(event.source !== undefined ? { source: event.source } : {}),
      ...(isRestrictedSource(event.source) ? { restricted: true } : {}),
      // An agent started it over REST, as one does with its own tool.
      ...(event.source?.kind === 'chat'
        ? { origin: 'machine' as const, spawnedByChatId: event.source.chatId }
        : {}),
      ...(event.name !== undefined ? { name: event.name } : {}),
      ...(event.chatId !== undefined ? { chatId: event.chatId } : {}),
      ...(event.nextSeq !== undefined ? { nextSeq: event.nextSeq } : {}),
      ...(event.localId !== undefined ? { localId: event.localId } : {}),
      ...(event.hidden === true ? { hidden: true } : {}),
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.permissionMode !== undefined ? { permissionMode: event.permissionMode } : {}),
      ...(event.preferredAccountId !== undefined
        ? { preferredAccountId: event.preferredAccountId }
        : {}),
      ...(event.disabledTools !== undefined ? { disabledTools: event.disabledTools } : {}),
    },
    async (spawnedChatId) => {
      if (event.goals !== undefined) {
        await daemon.goals.set(spawnedChatId, event.goals).catch((err: unknown) => {
          logger.warn(
            { op, chatId: spawnedChatId, err },
            'chat.spawn_request: setting goals failed',
          );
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
    },
  );
}

/** A chat's agent asked for a chat here, relayed by the server; the outcome always goes back to the caller. */
export function handleSpawn(
  event: PatchSpawnEvent,
  { daemon, logger, heldAccounts }: SpawnServices,
  sender: Sender,
): void {
  const { requestId, sourceChatId, folder } = event;
  const answer = (outcome: object): void =>
    sender({
      type: 'patch.spawn.response',
      requestId,
      sourceChatId,
      hostId: daemon.hostId,
      folder,
      ...outcome,
    } as WireEvent);
  if (
    event.preferredAccountId !== undefined &&
    !heldAccounts(event.model).includes(event.preferredAccountId)
  ) {
    const message = `account ${event.preferredAccountId} is not one of ${daemon.hostId}'s accounts for this backend`;
    logger.error({ sourceChatId }, `patch.spawn: ${message}`);
    answer({ ok: false, error: { code: 'account_not_found', message } });
    return;
  }
  daemon.spawner
    .spawnWithGoal(
      {
        folder,
        ...(event.model !== undefined ? { model: event.model } : {}),
        ...(event.prompt !== '' ? { prompt: event.prompt } : {}),
        // An agent or the CLI wrote the prompt, never the person.
        origin: 'machine' as const,
        ...(event.source !== undefined ? { source: event.source } : {}),
        // The asking chat may be on another computer, so the frame says it.
        ...(event.restricted ? { restricted: true } : {}),
        ...(event.disabledTools !== undefined ? { disabledTools: event.disabledTools } : {}),
        ...(event.name !== undefined ? { name: event.name } : {}),
        ...(event.permissionMode !== undefined ? { permissionMode: event.permissionMode } : {}),
        ...(event.hidden ? { hidden: true } : {}),
        ...(event.preferredAccountId !== undefined
          ? { preferredAccountId: event.preferredAccountId }
          : {}),
        spawnedByChatId: sourceChatId,
      },
      event.goal,
    )
    .then((chatId) => {
      logger.info({ chatId, sourceChatId, folder }, 'patch.spawn created a chat');
      answer({ ok: true, chatId });
    })
    .catch((err: unknown) => {
      const failure = describeSpawnFailure(err);
      logger.error({ err: failure.message, sourceChatId }, 'patch.spawn failed');
      answer({ ok: false, error: failure });
    });
}

/** `patch_send_to` for a chat here, relayed by the server: arms the goal, delivers, and answers whether the chat was busy. */
export function handleSendTo(
  event: PatchSendToEvent,
  { daemon }: SpawnServices,
  sender: Sender,
): void {
  const { requestId, sourceChatId, targetChatId } = event;
  const answer = (outcome: object): void =>
    sender({
      type: 'patch.send_to.response',
      requestId,
      sourceChatId,
      targetChatId,
      ...outcome,
    } as WireEvent);
  // A busy chat never refuses a message: it waits behind the running turn.
  const activity = daemon.stateEvent.activity(targetChatId);
  const queued = activity !== null && activity !== 'idle' && activity !== 'errored';
  // The turn the server would have held as a `chat.input` had this host been away.
  const input = chatInputToSendOptions({
    type: 'chat.input',
    chatId: targetChatId,
    message: event.message,
    localId: event.localId,
    origin: 'machine',
    ...(event.source !== undefined ? { source: event.source } : {}),
    ...(event.revealTarget ? { reveal: true } : {}),
    ...(event.restricted ? { restricted: true } : {}),
  });
  submitWithGoal(daemon, event.goal, input)
    .then(() => answer({ ok: true, queued }))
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

type ChatActionEvent = PatchStopEvent | PatchSnoozeEvent;
type Refusal = { code: ChatErrorCode; message: string };

/** Runs a relayed action on a chat here and sends the owning host's answer back through the server. */
function answerChatAction(
  event: ChatActionEvent,
  sender: Sender,
  act: () => Promise<Refusal | undefined>,
): void {
  const { requestId, sourceChatId, targetChatId } = event;
  const answer = (error?: Refusal): void =>
    sender({
      type: event.type === 'patch.stop' ? 'patch.stop.response' : 'patch.snooze.response',
      requestId,
      sourceChatId,
      targetChatId,
      ok: error === undefined,
      ...(error ? { error } : {}),
    });
  act().then(answer, (err: unknown) =>
    answer({
      code: err instanceof ChatNotFoundError ? 'chat_not_found' : 'sdk_error',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

/** `patch_stop` for a chat here, relayed by the server. */
export function handleStop(
  event: PatchStopEvent,
  { daemon, logger }: SpawnServices,
  sender: Sender,
): void {
  answerChatAction(event, sender, async () =>
    (await createChatCommands(daemon, logger).stop(event.targetChatId, { by: 'other' }))
      ? undefined
      : { code: 'capability_unsupported', message: INTERRUPT_UNSUPPORTED.message },
  );
}

/** `patch_snooze` for a chat here, relayed by the server once the account allowed it. */
export function handleSnooze(
  event: PatchSnoozeEvent,
  { daemon, logger }: SpawnServices,
  sender: Sender,
): void {
  answerChatAction(event, sender, async () => {
    await createChatCommands(daemon, logger).snooze(event.targetChatId, event.snoozedUntil);
    return undefined;
  });
}
