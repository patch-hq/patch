// Cross-chat tool-call log — "things agents did" (Settings → Activity).
//
// Every `patch_*` cross-chat tool call reaches `control.ts`'s `toolLogger` hook.
// The server keeps the account's log (`patch.tool_log.entry`), sent through the
// host outbox (spec/01 § Host outbox) like every other thing the server keeps.

import type { ToolLogEntry, WireEvent } from '@patch/wire';

/** The tool-log entry this host sends the server for one call. */
export function toolLogEvent(entry: ToolLogEntry): WireEvent {
  return { type: 'patch.tool_log.entry', entry };
}
