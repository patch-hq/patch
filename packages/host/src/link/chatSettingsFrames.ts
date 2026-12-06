import type { ChatErrorCode, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { Daemon } from '../chatRunner.js';
import { chatErrorFrame, createChatCommands } from './chatCommands.js';
import type { FrameTable } from './router.js';

export interface ChatSettingsServices {
  daemon: Daemon;
  logger: Logger;
  describeHost: () => WireEvent;
  heldAccounts: (model: string | undefined) => string[];
}

/**
 * The per-chat setting frames. A refused change leaves the chat exactly as it
 * was and says so on the wire; none of them guesses a near match.
 */
export function chatSettingsFrames({
  daemon,
  logger,
  describeHost,
  heldAccounts,
}: ChatSettingsServices): FrameTable {
  const chats = createChatCommands(daemon, logger);
  /** The acknowledgement of an accepted change is the `chat.state` the daemon emits. */
  const change = (
    what: string,
    chatId: string,
    detail: object,
    run: () => Promise<void>,
    send: (e: WireEvent) => void,
  ): void => {
    run().then(
      () => logger.info({ chatId, ...detail }, `chat ${what} changed`),
      (err: unknown) => {
        const message = (err as Error).message;
        const code = ((err as { code?: string }).code ?? 'chat_not_found') as ChatErrorCode;
        logger.warn({ chatId, ...detail, err: message }, `chat ${what} change refused`);
        send(chatErrorFrame(chatId, code, message));
      },
    );
  };
  return {
    // The permission mode is all this frame can say: one without it has nothing to set.
    'chat.settings': (e, send) => {
      if (e.permissionMode === undefined) {
        logger.warn({ chatId: e.chatId }, 'chat.settings: no permissionMode');
        send(
          chatErrorFrame(
            e.chatId,
            'invalid_frame',
            'chat.settings carries no permissionMode; there is nothing to set',
          ),
        );
        return;
      }
      try {
        daemon.permissionMode.set(e.chatId, e.permissionMode);
      } catch (err) {
        logger.warn(
          { chatId: e.chatId, err: (err as Error).message },
          'chat.settings: unknown chat',
        );
        send(chatErrorFrame(e.chatId, 'chat_not_found', (err as Error).message));
        return;
      }
      logger.info(
        { chatId: e.chatId, permissionMode: e.permissionMode },
        'chat permission mode set',
      );
      // The count of chats off the default is part of this host's self-description.
      send(describeHost());
    },
    // A chat is always on some model, so the field is required and always means "switch".
    'chat.model_request': (e, send) =>
      change(
        'model',
        e.chatId,
        { model: e.model },
        () => chats.setModel(e.chatId, e.model, e.retry ? { retry: e.retry } : undefined),
        send,
      ),
    'chat.effort_request': (e, send) =>
      change(
        'effort',
        e.chatId,
        { effort: e.effort },
        () => chats.setEffort(e.chatId, e.effort),
        send,
      ),
    // A provider switch is a new linked chat now, so there is nothing to recover: said, never swallowed.
    'chat.handoff_recover_request': (e, send) =>
      send(
        chatErrorFrame(
          e.chatId,
          'sdk_error',
          'Provider switches start a new linked chat now; choose the other model again to start one.',
        ),
      ),
    'chat.account_request': (e, send) => {
      const { chatId, preferredAccountId } = e;
      const refuse = (code: ChatErrorCode, message: string): void => {
        logger.warn({ chatId, preferredAccountId, message }, 'chat account change refused');
        send(chatErrorFrame(chatId, code, message));
      };
      const chat = daemon.chatState.get(chatId);
      if (!chat) return refuse('chat_not_found', `no chat ${chatId} on this host`);
      // Only an account this host holds for the chat's own backend.
      if (preferredAccountId !== null) {
        const held = heldAccounts(chat.model);
        if (!held.includes(preferredAccountId)) {
          return refuse(
            'account_not_found',
            `account ${preferredAccountId} is not one of ${daemon.hostId}'s accounts for this chat's backend (holds: ${held.join(', ') || 'none'})`,
          );
        }
      }
      daemon.settings.setPreferredAccount(chatId, preferredAccountId);
      logger.info({ chatId, preferredAccountId }, 'chat preferred account set');
    },
  };
}
