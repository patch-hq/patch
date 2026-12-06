import { isEditToolCall as isEditToolCallWire, isGroupableToolCall } from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore.js';

/** Tools whose successful reply is an instruction to the model, not information. */
export function isFileWriteTool(tool: string | undefined): boolean {
  return tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit';
}

// A file-edit call renders its own row with an inline diff, so it is never
// folded into a tool-run group (spec/14 ## Main chat panel — "File-edit calls
// and Monitor calls stay directly in the transcript").
export function isEditToolCall(entry: ChatEventEntry): boolean {
  return typeof entry.tool === 'string' && isEditToolCallWire(entry.tool, entry.toolArgs);
}

/**
 * Can this entry be folded into a tool-run group? The call half of the rule is
 * `@patch/wire`'s, shared with mobile and with the host that summarises runs.
 */
export function isGroupableToolEntry(entry: ChatEventEntry): boolean {
  if (entry.kind === 'tool_result') return true;
  if (entry.kind !== 'tool_call') return false;
  return isGroupableToolCall(entry.tool, entry.toolArgs);
}
