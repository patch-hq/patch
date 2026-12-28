// The Manager's chat: taken up or let go as the server says where it lives (`chat.moved`), and announced to the server.

import type { ChatMovedEvent, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { Daemon } from './chatRunner.js';
import type { HostSettings } from './hostSettings.js';
import type { MetaStore } from './meta.js';
import { ensureSpecialThread, isSpecialThreadId } from './specialThreads.js';

export interface SpecialThreadsHostDeps {
  hostId: string;
  /** Where the special threads' folders live. */
  patchHome: string;
  settings: HostSettings;
  metaStore: MetaStore;
  daemon: () => Daemon;
  /** Sends to the server without recomputing the folder list. */
  forward: (event: WireEvent) => void;
  logger: Logger;
}

export function createSpecialThreadsHost(deps: SpecialThreadsHostDeps) {
  const { settings, logger } = deps;

  const applyModel = (): void => {
    if (settings.specialThreadModel === undefined || !deps.daemon().chatState.has('thread_manager'))
      return;
    const model = settings.specialThreadModel;
    deps
      .daemon()
      .settings.applySpecialThreadModel(model)
      .then(
        () => logger.info({ model }, 'special thread model applied'),
        (err: unknown) =>
          logger.warn({ model, err: (err as Error).message }, 'special thread model refused'),
      );
  };

  /** Tell the server about one chat: that it exists, and its current state. */
  const announceChat = (state: ReturnType<Daemon['chatState']['list']>[number]): void => {
    const daemon = deps.daemon();
    const parentName =
      state.spawnedByChatId !== undefined
        ? daemon.chatState.get(state.spawnedByChatId)?.name
        : undefined;
    deps.forward({
      type: 'chat.spawned',
      chatId: state.chatId,
      hostId: deps.hostId,
      folder: state.folder,
      ...(state.spawnedByChatId !== undefined ? { parentChatId: state.spawnedByChatId } : {}),
      ...(parentName ? { parentChatName: parentName } : {}),
      ...(state.subagent !== undefined ? { subagentOf: state.subagent.parentChatId } : {}),
    });
    // The full frame: the server's registry is rebuilt from this replay, and a field left out
    // is forgotten there until something next changes it.
    const stateEvent = daemon.stateEvent.build(state.chatId);
    if (!stateEvent) throw new Error(`announceChat: no state for chat ${state.chatId}`);
    deps.forward(stateEvent);
  };

  return {
    applyModel,
    announceChat,
    /** The server says where a chat lives now: this host takes it up, or lets it go. */
    async handleMoved(event: ChatMovedEvent): Promise<void> {
      const daemon = deps.daemon();
      if (event.toHostId !== deps.hostId) {
        await daemon.lifecycle.leaveChat(event.chatId);
        return;
      }
      if (!isSpecialThreadId(event.chatId)) {
        throw new Error(`chat.moved: ${event.chatId} is not a chat that moves by its id`);
      }
      ensureSpecialThread(
        {
          patchHome: deps.patchHome,
          metaStore: deps.metaStore,
          chatState: daemon.chatState,
          now: () => Date.now(),
          logger,
          permissionModeDefault: daemon.permissionMode.default(),
        },
        event.chatId,
        event.folder,
      );
      daemon.specialThread.continueFrom(event.chatId, event.nextSeq);
      if (event.track) daemon.specialThread.continueOnTrack(event.chatId, event.track);
      if (event.disabledTools)
        daemon.specialThread.takeDisabledTools(event.chatId, event.disabledTools);
      // A chat this host already holds moves folder in place.
      if (event.folder !== undefined) daemon.specialThread.setFolder(event.folder);
      applyModel();
      announceChat(daemon.chatState.require(event.chatId));
    },
  };
}
export type SpecialThreadsHost = ReturnType<typeof createSpecialThreadsHost>;
