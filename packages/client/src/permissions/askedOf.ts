import type { AskedRequest } from '@patch/wire';
import type { ChatEventEntry } from '../chat/types.js';

/** A request in the transcript, as `requestView` takes it. */
export const askedOf = (entry: ChatEventEntry): AskedRequest => ({
  tool: entry.tool,
  args: entry.toolArgs,
  description: entry.permissionDescription,
  agentWords: entry.permissionAgentWords,
  fileChanges: entry.permissionFileChanges,
});
