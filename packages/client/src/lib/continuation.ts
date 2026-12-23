import { compactModelLabel } from '@patch/wire';
import type { ChatRow } from '../chat/row.js';

/** What changed between two linked chats, e.g. `Opus 5.5 → GPT-5.5` or `laptop → server`. */
export function continuationChange(
  earlier: Pick<ChatRow, 'model' | 'hostId'> | undefined,
  later: Pick<ChatRow, 'model' | 'hostId'> | undefined,
  hostName: (hostId: string) => string | null,
): string | null {
  if (!earlier || !later) return null;
  if (earlier.hostId !== later.hostId) {
    const [from, to] = [hostName(earlier.hostId), hostName(later.hostId)];
    return from === null || to === null ? null : `${from} → ${to}`;
  }
  if (earlier.model && later.model && earlier.model !== later.model) {
    return `${compactModelLabel(earlier.model)} → ${compactModelLabel(later.model)}`;
  }
  return null;
}
