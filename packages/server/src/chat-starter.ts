// Starting a chat on a host, for whoever asks: `POST /api/chats` and a connected app. A `chat.spawn_request` goes
// to the host and its `chat.spawned` or `chat.error` is waited for. Silence is said to be silence: claiming
// success on a timeout once handed a client a chatId the host had never received.

import type { Logger } from 'pino';
import {
  backendIdForModel,
  backendUsable,
  pickAvailableModel,
  type ChatErrorCode,
  type ChatInputEvent,
  type ChatSpawnRequestEvent,
  type ChatStateEvent,
  type Open,
  type ReportedBackend,
  type WireEvent,
} from '@patch/wire';
import type { ChatState } from './chat-state.js';
import { draftRefused, type HeldRefusalDeps } from './held-refusal.js';
import type { HostLink } from './host-link.js';
import type { ModelCatalogues } from './model-catalogues.js';
import type { Roster } from './roster.js';

/** The host re-reads its backend credential before it creates the chat, so a cold host can take well over 5s. */
const SPAWN_ERROR_WAIT_MS = 20_000;

/** What a host answers a spawn with when it will not make the chat. */
const SPAWN_REFUSALS: ReadonlySet<string> = new Set([
  'no_model_catalogue',
  'account_not_found',
  'folder_not_found',
]);

export interface ChatStarterDeps {
  logger: Logger;
  hostLink: HostLink;
  modelCatalogues: Pick<ModelCatalogues, 'read'>;
  roster: Pick<Roster, 'get'>;
  chatState: ChatState;
  /** Drop the messages and requests the server holds for a chat. */
  dropHeld: (chatId: string) => void;
  /** The messages the server holds for a chat, read without taking them. */
  heldMessages: (chatId: string) => readonly ChatInputEvent[];
  /** Where a refused first message goes so it is not lost, and what the spawn that was refused asked for. */
  heldRefusal: HeldRefusalDeps;
  /** The account's `defaultModel`: the model a spawn that names none runs on. */
  defaultModel?: () => string | undefined;
  /** What a host last reported for one backend's accounts; lets a model-less spawn skip a provider with nothing able to run. */
  accountReport?: (hostId: string, backendId: string) => ReportedBackend | undefined;
  spawnErrorWaitMs?: number;
  /** Sends a `chat.state` the server produced to every surface. */
  broadcastChatState?: (event: ChatStateEvent) => void;
}

export interface SpawnFailure {
  code: Open<ChatErrorCode>;
  message: string;
  /** The id the refusal went out to every surface under; the caller retracts the row a surface drew for it. */
  wireChatId: string;
}

/** `held`: its host is away, and starts it on return. */
export type StartOutcome = 'spawned' | 'held' | 'timeout' | SpawnFailure;

export type ChatStart = Omit<ChatSpawnRequestEvent, 'type'> & { chatId: string };

interface Waiter {
  resolve: (result: SpawnFailure | 'spawned') => void;
  timer: NodeJS.Timeout;
}

export class ChatStarter {
  private readonly waiting = new Map<string, Waiter>();

  constructor(private readonly deps: ChatStarterDeps) {
    deps.hostLink.onEvent((event, fromHostId) => this.observe(event, fromHostId));
  }

  /** Starts a chat for `surfaceId` and says what its host answered. */
  async start(surfaceId: string, chat: ChatStart, continuedFrom?: string): Promise<StartOutcome> {
    const { chatId, hostId, folder, localId, prompt } = chat;
    const model = chat.model ?? (await this.availableDefault(hostId));
    const frame: ChatSpawnRequestEvent = {
      type: 'chat.spawn_request',
      ...chat,
      ...(model !== undefined ? { model } : {}),
    };

    if (!this.deps.hostLink.isOnline(hostId)) {
      // The inbox holds the spawn on disk for the host; the chat exists meanwhile, as a row only the host's return fills in.
      this.deps.hostLink.send(surfaceId, frame);
      this.deps.heldRefusal.spawns.put(chatId, {
        ...(prompt !== undefined ? { prompt } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(continuedFrom !== undefined ? { continuedFrom } : {}),
      });
      this.deps.broadcastChatState?.(
        await this.deps.chatState.holdSpawn({
          chatId,
          hostId,
          folder,
          localId,
          hidden: chat.hidden === true,
        }),
      );
      this.deps.logger.info({ chatId, hostId, folder }, 'spawn held for an offline host');
      return 'held';
    }

    // The waiter is registered before the frame goes out so a fast reply is never missed.
    const outcome = new Promise<SpawnFailure | 'spawned' | 'timeout'>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(chatId);
        this.deps.hostLink.forgetSpawn(chatId);
        resolve('timeout');
      }, this.deps.spawnErrorWaitMs ?? SPAWN_ERROR_WAIT_MS);
      this.waiting.set(chatId, { resolve, timer });
    });
    this.deps.hostLink.expectSpawn(chatId, hostId);
    this.deps.hostLink.send(surfaceId, frame);
    this.deps.logger.info({ chatId, folder, surfaceId }, 'spawn forwarded to host');

    const result = await outcome;
    if (result === 'timeout') {
      this.deps.logger.warn({ chatId }, 'host did not confirm spawn');
      return result;
    }
    if (result !== 'spawned') {
      this.deps.logger.warn({ chatId, ...result }, 'synchronous spawn failure');
      return result.code === 'folder_not_found'
        ? {
            ...result,
            message: `folder does not exist on the host: ${folder}. Note: paths are checked on the host container/host, not the caller's host.`,
          }
        : result;
    }
    if (localId !== undefined) await this.deps.chatState.recordSpawnLocalId(chatId, localId);
    return 'spawned';
  }

  private settle(chatId: string, result: SpawnFailure | 'spawned'): boolean {
    const w = this.waiting.get(chatId);
    if (!w) return false;
    this.waiting.delete(chatId);
    this.deps.hostLink.forgetSpawn(chatId);
    clearTimeout(w.timer);
    w.resolve(result);
    return true;
  }

  private observe(event: WireEvent, fromHostId: string | null): void {
    // Only a host's answer decides a spawn: a notice the server made itself (no host) is about some other frame.
    if (fromHostId === null) return;
    if (event.type === 'chat.spawned') {
      this.settle(event.chatId, 'spawned');
      this.deps.heldRefusal.spawns.forget(event.chatId);
    }
    if (event.type !== 'chat.error') return;
    const answered = this.settle(event.chatId, {
      code: event.error.code,
      message: event.error.message,
      wireChatId: event.chatId,
    });
    // No request is waiting: the spawn was held for a host that was away, and this is its answer on its return.
    if (!answered && SPAWN_REFUSALS.has(event.error.code)) {
      void this.recordHeldRefusal(event, fromHostId);
    }
  }

  /** The chat says why it could not start, the way a held message that ran out does: kept, told to every device. */
  private async recordHeldRefusal(
    event: Extract<WireEvent, { type: 'chat.error' }>,
    fromHostId: string,
  ): Promise<void> {
    try {
      const row = await this.deps.roster.get(event.chatId);
      // Only the chat's own host can refuse its spawn, and only while the server is holding it.
      if (row?.spawnHeld !== true || row.hostId !== fromHostId) return;
      // What the person wrote cannot reach a chat that does not exist. It is written whole into a synced new-chat
      // draft first, and only then taken off the queue, so a failure on the way leaves it where it was.
      const drafted = draftRefused(this.deps.heldRefusal, {
        chatId: event.chatId,
        hostId: row.hostId,
        folder: row.folder,
        messages: this.deps.heldMessages(event.chatId),
        logger: this.deps.logger,
      });
      this.deps.dropHeld(event.chatId);
      const why = event.error.message.replace(/[.\s]+$/, '');
      const where =
        drafted.kind === 'drafted' && drafted.draftId !== null
          ? ' What you wrote is in a new-chat draft.'
          : '';
      const lost =
        drafted.kind === 'drafted' && drafted.lost.length > 0
          ? ` Not kept: ${drafted.lost.join(', ')}.`
          : '';
      const state = await this.deps.chatState.refuseHeldSpawn(
        event.chatId,
        `The host could not start this chat: ${why}.${where}${lost}`,
      );
      if (state) this.deps.broadcastChatState?.(state);
    } catch (err) {
      this.deps.logger.error(
        { err, chatId: event.chatId },
        'a held spawn was refused but its chat could not be told',
      );
    }
  }

  /** The account default, moved to the first model with an account that can run it on this host. */
  private async availableDefault(hostId: string): Promise<string | undefined> {
    const preferred = this.deps.defaultModel?.();
    if (preferred === undefined || !this.deps.accountReport) return preferred;
    const reportFor = (backendId: string) => this.deps.accountReport!(hostId, backendId);
    if (backendUsable(reportFor(backendIdForModel(preferred)))) return preferred;
    const catalogue = await this.deps.modelCatalogues.read(hostId);
    if (catalogue === 'unanswered') {
      this.deps.logger.warn(
        { hostId, preferred },
        'catalogue did not answer; keeping the default model',
      );
      return preferred;
    }
    return pickAvailableModel({
      preferred,
      catalogue: catalogue.models.map((m) => m.id),
      reportFor,
    });
  }
}
