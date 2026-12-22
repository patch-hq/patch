import { Daemon } from '../chatRunner.js';
import { AttachmentChatNotFoundError } from '../chatAttachments.js';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';

/** Stores an uploaded attachment under the chat's dir; an unknown chat or write failure is a typed error. */
export function handleAttachmentStore(
  event: import('@patch/wire').PatchAttachmentStoreRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
  logger: Logger,
): void {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(event.dataBase64, 'base64');
    /* v8 ignore start -- Buffer.from(str, 'base64') only throws for non-string input, which the wire schema rules out. */
  } catch (err) {
    sender({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'invalid_data', message: `bad base64 data: ${(err as Error).message}` },
    });
    return;
  }
  /* v8 ignore stop */
  if (bytes.byteLength === 0) {
    sender({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'invalid_data', message: 'empty attachment' },
    });
    return;
  }
  try {
    const { path } = daemon.attachments.store({
      chatId: event.chatId,
      id: event.id,
      name: event.name,
      mimeType: event.mimeType,
      kind: event.kind,
      bytes,
    });
    sender({ type: 'patch.attachment.store_response', requestId: event.requestId, ok: true, path });
  } catch (err) {
    const code = err instanceof AttachmentChatNotFoundError ? 'chat_not_found' : 'internal';
    logger.warn(
      { err: (err as Error).message, chatId: event.chatId, id: event.id, code },
      'patch.attachment.store_request: store failed',
    );
    sender({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code, message: (err as Error).message },
    });
  }
}

/** Frees a composer-draft attachment; a missing file is fine, an unknown chat or write failure is a typed error. */
export function handleAttachmentDelete(
  event: import('@patch/wire').PatchAttachmentDeleteRequestEvent,
  daemon: Daemon,
  sender: (e: WireEvent) => void,
  logger: Logger,
): void {
  try {
    daemon.attachments.remove({ chatId: event.chatId, id: event.id, name: event.name });
    sender({ type: 'patch.attachment.delete_response', requestId: event.requestId, ok: true });
  } catch (err) {
    const code = err instanceof AttachmentChatNotFoundError ? 'chat_not_found' : 'internal';
    logger.warn(
      { err: (err as Error).message, chatId: event.chatId, id: event.id, code },
      'patch.attachment.delete_request: delete failed',
    );
    sender({
      type: 'patch.attachment.delete_response',
      requestId: event.requestId,
      ok: false,
      error: { code, message: (err as Error).message },
    });
  }
}
