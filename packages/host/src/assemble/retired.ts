import type { Logger } from 'pino';
import type { createMetaStore } from '../meta.js';
import { removeRetiredNativeCopies } from '../retiredNativeCopies.js';
import { removeRetiredSpeakersFolder } from '../retiredSpeakersThread.js';
import { removeRetiredTelegramFolder } from '../retiredTelegramThread.js';

/** The once-only clean-up of state older builds left behind. */
export function removeRetiredHostState(
  patchHome: string,
  metaStore: ReturnType<typeof createMetaStore>,
  logger: Logger,
): void {
  removeRetiredNativeCopies({
    patchHome,
    folderOf: (chatId) => {
      try {
        return metaStore.read(chatId)?.folder;
      } catch (err) {
        logger.warn({ chatId, err: (err as Error).message }, 'chat meta unreadable');
        return undefined;
      }
    },
    logger,
  });
  removeRetiredTelegramFolder(patchHome, logger);
  removeRetiredSpeakersFolder(patchHome, logger);
}
