import { isEditToolCall as isEditToolCallWire } from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore.js';

/** Tools whose successful reply is an instruction to the model, not information. */
export function isFileWriteTool(tool: string | undefined): boolean {
  return tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit';
}

// A file-edit call renders its own row with an inline diff, so it is never folded into a tool-run group.
export function isEditToolCall(entry: ChatEventEntry): boolean {
  return typeof entry.tool === 'string' && isEditToolCallWire(entry.tool, entry.toolArgs);
}
