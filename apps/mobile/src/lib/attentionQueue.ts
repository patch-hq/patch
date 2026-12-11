// Needs-attention filter (spec/15-design-mobile.md § Needs attention;
// spec/14-design-web.md § Chat lifecycle → Needs attention toggle). Mirrors
// packages/web/src/lib/chatGroups.ts's `needsAttention` exactly, so the phone
// and the sidebar can never disagree about what "needs you" means.

import { deriveBadge } from '../stores/types';
import type { ChatRow } from '../stores/types';

/**
 * A chat needs attention when its badge is `done` (finished, unread),
 * `permission` (paused, needs a yes/no), or `errored` (the last turn failed —
 * dropping it out here would take a failed chat OUT of the queue, the exact
 * opposite of the point), or when the agent left it on a declared `question`
 * (paused on the user and needs an answer even once seen) or elected to
 * `report` it (the one state the agent chooses for itself). `working` (still
 * going) and `background` / `monitoring` (not yet a result to look at) are
 * deliberately excluded — none of them is a result yet.
 */
export function needsAttention(row: ChatRow): boolean {
  const badge = deriveBadge(row);
  return (
    badge === 'done' || badge === 'permission' || badge === 'errored' || row.statusKind === 'report'
  );
}
