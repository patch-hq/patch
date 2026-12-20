// The prompt catalogue (BUILD-PLAN § 1). Part 0 ships the types, the renderer, the legacy-field
// table and the context manifest; the entries arrive group by group in part 1.

import { createCatalogue } from './catalogue.js';
import { AGENT_ENTRIES } from './agent.js';
import { GOAL_ENTRIES } from './goal.js';
import { JOB_ENTRIES, MEETING_ENTRIES } from './meetings.js';
import { NOTE_ENTRIES } from './notes.js';
import { ONESHOT_ENTRIES } from './oneshots.js';
import { TOOL_ENTRIES } from './tools.js';
import { VOICE_ENTRIES } from './voice.js';
import type { PromptEntry } from './types.js';

export * from './types.js';
export * from './render.js';
export * from './catalogue.js';
export * from './legacy.js';
export * from './context.js';
export * from './sent.js';
export * from './diff.js';
export { GENERATED_TOOL_PROMPTS } from './tools.generated.js';
export {
  patchToolPromptId,
  voiceToolPromptId,
  type GeneratedTool,
  type GeneratedPatchTool,
  type GeneratedToolPrompts,
} from './tools.js';

/** Every Patch prompt, group by group in the order of the Prompts page. */
export const PROMPT_ENTRIES: readonly PromptEntry[] = [
  ...GOAL_ENTRIES,
  ...NOTE_ENTRIES,
  ...AGENT_ENTRIES,
  ...JOB_ENTRIES,
  ...MEETING_ENTRIES,
  ...ONESHOT_ENTRIES,
  ...VOICE_ENTRIES,
  ...TOOL_ENTRIES,
];

export const PROMPT_CATALOGUE = createCatalogue(PROMPT_ENTRIES);
