// `patch.watch_checkin.request` / `patch.watch_output.request` handlers: the surface-facing
// counterpart to the agent-facing `patch_watch_*` MCP tools (mcp.ts), answered from
// `WatchScheduler` (watch.ts). The list and the stop live in the chat's running list
// (chat/running.ts).

import type { Logger } from 'pino';
import type {
  PatchWatchCheckInRequestEvent,
  PatchWatchOutputRequestEvent,
  WireEvent,
} from '@patch/wire';

export interface WatchRequestsDeps {
  hasChat(chatId: string): boolean;
  setWatchCheckIn(chatId: string, taskId: string, checkInSec: number): boolean;
  watchOutput(chatId: string, taskId: string, tail: number): string;
}

export function handleWatchCheckInRequest(
  event: PatchWatchCheckInRequestEvent,
  deps: WatchRequestsDeps,
  sender: (e: WireEvent) => void,
  logger: Logger,
): void {
  if (!deps.hasChat(event.chatId)) {
    sender({
      type: 'patch.watch_checkin.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'chat_not_found', message: `chat not found: ${event.chatId}` },
    });
    return;
  }
  try {
    const updated = deps.setWatchCheckIn(event.chatId, event.taskId, event.checkInSec);
    sender({ type: 'patch.watch_checkin.response', requestId: event.requestId, ok: true, updated });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, chatId: event.chatId, taskId: event.taskId },
      'patch.watch_checkin.request: setWatchCheckIn failed',
    );
    sender({
      type: 'patch.watch_checkin.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'internal', message: (err as Error).message },
    });
  }
}

export function handleWatchOutputRequest(
  event: PatchWatchOutputRequestEvent,
  deps: WatchRequestsDeps,
  sender: (e: WireEvent) => void,
  logger: Logger,
): void {
  if (!deps.hasChat(event.chatId)) {
    sender({
      type: 'patch.watch_output.response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'chat_not_found', message: `chat not found: ${event.chatId}` },
    });
    return;
  }
  try {
    const output = deps.watchOutput(event.chatId, event.taskId, event.tail);
    sender({ type: 'patch.watch_output.response', requestId: event.requestId, ok: true, output });
  } catch (err) {
    const message = (err as Error).message;
    // WatchScheduler.output throws "no such task" for an unknown id.
    const code = message.includes('no such task') ? 'task_not_found' : 'internal';
    if (code === 'internal') {
      logger.warn(
        { err: message, chatId: event.chatId, taskId: event.taskId },
        'patch.watch_output.request: watchOutput failed',
      );
    }
    sender({
      type: 'patch.watch_output.response',
      requestId: event.requestId,
      ok: false,
      error: { code, message },
    });
  }
}
