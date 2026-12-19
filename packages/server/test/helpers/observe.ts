import type { WireEvent } from '@patch/wire';
import type { ChatState } from '../../src/chat-state.js';

/** A host frame as ingest applies it: the chat's row is held, then the frame is applied and written. */
export async function observe(
  state: Pick<ChatState, 'open' | 'observe'>,
  event: object,
): Promise<void> {
  const chatId = (event as { chatId?: unknown }).chatId;
  if (typeof chatId === 'string') await state.open(chatId);
  await state.observe(event as WireEvent);
}
