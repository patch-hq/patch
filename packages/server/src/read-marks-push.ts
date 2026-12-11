// Read-mark push (spec/05 § Chat status — Server). A phone that is put away
// holds no socket, so a read on another surface reaches it as a silent data
// push, which makes it refresh its chat list and ready chip. The phone that made
// the change already holds it and is not woken.

import type { Logger } from 'pino';
import type { ReadMarkChange, ReadMarkStore } from './read-marks.js';

export interface ReadMarkPushDeps {
  readMarks: Pick<ReadMarkStore, 'onChange' | 'get'>;
  /** Every phone that can be pushed: its surface and token. */
  phones: () => { surfaceId: string; token: string }[];
  /** Send a data-only push (nothing shown) to these tokens. */
  sendData: (tokens: string[], data: Record<string, string>) => Promise<{ failed: string[] }>;
  logger: Pick<Logger, 'info' | 'error'>;
}

/**
 * One push per change, however many chats it moved: `chatId` and `readSeq` are
 * the first chat's and `count` how many moved. The phone's list is the truth;
 * the push only tells it to refresh.
 */
export function readMarkPushData(
  change: ReadMarkChange,
  readSeq: (chatId: string) => number,
): Record<string, string> {
  const chatId = change.chatIds[0]!;
  return {
    kind: 'chat_read',
    chatId,
    readSeq: String(readSeq(chatId)),
    count: String(change.chatIds.length),
  };
}

/** A change the server made itself (a notification) has no surface and no push: the notification's own push already wakes the phone. */
export function startReadMarkPush(deps: ReadMarkPushDeps): () => void {
  return deps.readMarks.onChange((change) => {
    if (change.surfaceId === undefined) return;
    const tokens = [
      ...new Set(
        deps
          .phones()
          .filter((p) => p.surfaceId !== change.surfaceId)
          .map((p) => p.token),
      ),
    ];
    if (tokens.length === 0) return;
    deps
      .sendData(
        tokens,
        readMarkPushData(change, (id) => deps.readMarks.get(id)),
      )
      .then(({ failed }) => {
        deps.logger.info(
          { chats: change.chatIds.length, phones: tokens.length, failed: failed.length },
          'read-marks: pushed to phones',
        );
      })
      .catch((err: unknown) => {
        deps.logger.error({ err: (err as Error).message }, 'read-marks: push to phones failed');
      });
  });
}
