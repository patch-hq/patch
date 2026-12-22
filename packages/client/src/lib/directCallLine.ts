import {
  reportDirectCallStart,
  type DirectCallPost,
  type ReadingAt,
} from '@patch/wire/direct-call-runtime';

interface CallIds {
  callId: string;
  chatId: string;
}

/** The call a device's line is for, and the chat it is on once the call is set up. */
export function directLineOf(
  line: { callId: string } | null,
  call: CallIds | null,
): { callId: string; chatId?: string } | null {
  if (line === null) return null;
  return call?.callId === line.callId ? { callId: line.callId, chatId: call.chatId } : line;
}

/** Tell the call's host this device is running its line, so the call is live there. */
export function announceDirectCall(post: DirectCallPost, spec: CallIds): Promise<void> {
  return reportDirectCallStart({ post, chatId: spec.chatId, callId: spec.callId }).catch(
    (e: Error) => console.error('call record:', e.message),
  );
}

/** Tell the call's host where reading would carry on, so a move to another device picks up there. */
export function reportDirectReading(
  post: DirectCallPost,
  spec: CallIds & { readFrom?: ReadingAt },
  at: ReadingAt,
): void {
  spec.readFrom = at;
  post('/api/voice/direct/reading', { chatId: spec.chatId, callId: spec.callId, ...at }).catch(
    (e: Error) => console.error('call reading:', e.message),
  );
}
