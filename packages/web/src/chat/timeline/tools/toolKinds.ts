import {
  isEditToolCall as isEditToolCallWire,
  isGroupableToolCall,
  todoCardItems,
} from '@patch/wire';
import { parseAskHuman, sendToCall } from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore.js';
import { toolLabel } from '../../../lib/toolsCatalog.js';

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

/**
 * A call whose own row is the thing shown — a `view_file`, a notification, a
 * plan card — however the stream spelled the tool's name. Its result is drawn
 * inside that row, never as a second one.
 */
export function isViewFileCall(entry: ChatEventEntry): boolean {
  return (
    entry.kind === 'tool_call' &&
    !!entry.tool &&
    (toolLabel(entry.tool) === 'view_file' ||
      toolLabel(entry.tool) === 'link_file' ||
      toolLabel(entry.tool) === 'patch_notify' ||
      toolLabel(entry.tool) === 'patch_agent' ||
      toolLabel(entry.tool) === 'patch_delegate' ||
      sendToCall(entry.tool, entry.toolArgs) !== null ||
      (toolLabel(entry.tool) === 'patch_ask_human' && parseAskHuman(entry.toolArgs) !== null) ||
      (entry.tool === 'TodoWrite' && todoCardItems(entry.toolArgs) !== null))
  );
}
