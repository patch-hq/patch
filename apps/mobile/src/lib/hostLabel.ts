// Host label for a chat row whose title is shared with a chat on another host
// (spec/04 § Name). Everywhere else the row carries no host.

import { roster, useRoster } from '../stores/rosterIndex';
import { usePresenceStore, hostNameOf } from '../stores/presenceStore';
import type { ChatRow } from '../stores/types';
import { deriveChatTitle } from './labels';

/** The row's host name when its title also names a chat on another host, else null. */
export function useAmbiguousHostLabel(row: ChatRow): string | null {
  const title = deriveChatTitle(row);
  const ambiguous = useRoster(() => roster.isAmbiguous(title), 'titles');
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[row.hostId], row.hostId));
  return ambiguous ? hostName.trim() : null;
}
