// Pure wording for the call strip, the on-call pill and the voice overlays
// (spec/15 § Voice states). Kept out of the components so every surface names
// the same state the same way and the rules are unit-testable.

import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { deriveChatTitle } from './labels';

/** `m:ss`, or `h:mm:ss` from an hour, for a duration in ms (never negative — a skewed clock reads 0:00). */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** The name a call pill shows for the chat the call is on. */
export function callChatName(
  chatId: string,
  row: { name: string | null; chatId: string; folder: string } | undefined,
): string {
  if (chatId === SPECIAL_THREAD_IDS.manager) return 'Manager';
  return row ? deriveChatTitle(row) : 'Chat';
}
