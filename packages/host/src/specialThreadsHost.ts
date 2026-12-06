// The Manager's chat on this host: created only where the account runs it, and
// announced to the server so its registry matches.

import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { Daemon } from './chatRunner.js';
import type { HostSettings } from './hostSettings.js';
import type { MetaStore } from './meta.js';
import { ensureSpecialThreads, SPECIAL_THREAD_IDS, specialThreadFolder } from './specialThreads.js';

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
    if (settings.specialThreadModel === undefined || !settings.runsManager) return;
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

  /** The Manager's prompt and folder, onto the Manager chat if this host runs it. */
  const applyManagerSettings = (): void => {
    if (!settings.runsManager) return;
    const { specialThread } = deps.daemon();
    if (settings.managerPrompt !== undefined) specialThread.setPrompt(settings.managerPrompt);
    if (settings.managerFolder === undefined) return;
    specialThread.setFolder(
      settings.managerFolder === ''
        ? specialThreadFolder(deps.patchHome, 'thread_manager')
        : settings.managerFolder,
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
    });
    // The full frame: the server's registry is rebuilt from this replay, and a field left out
    // is forgotten there until something next changes it.
    const stateEvent = daemon.stateEvent.build(state.chatId);
    if (!stateEvent) throw new Error(`announceChat: no state for chat ${state.chatId}`);
    deps.forward(stateEvent);
  };

  return {
    applyModel,
    applyManagerSettings,
    announceChat,
    create(): void {
      const daemon = deps.daemon();
      ensureSpecialThreads({
        patchHome: deps.patchHome,
        metaStore: deps.metaStore,
        chatState: daemon.chatState,
        now: () => Date.now(),
        logger,
        permissionModeDefault: daemon.permissionMode.default(),
      });
      applyModel();
      applyManagerSettings();
    },
    announce(): void {
      const daemon = deps.daemon();
      for (const id of Object.values(SPECIAL_THREAD_IDS)) {
        const state = daemon.chatState.get(id);
        if (state) announceChat(state);
      }
    },
  };
}
export type SpecialThreadsHost = ReturnType<typeof createSpecialThreadsHost>;
