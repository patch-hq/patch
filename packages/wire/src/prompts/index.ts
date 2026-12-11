// The prompt catalogue (BUILD-PLAN § 1). Part 0 ships the types, the renderer, the legacy-field
// table and the context manifest; the entries arrive group by group in part 1.

import { createCatalogue } from './catalogue.js';
import type { PromptEntry } from './types.js';

export * from './types.js';
export * from './render.js';
export * from './catalogue.js';
export * from './legacy.js';
export * from './context.js';

/** Every Patch prompt. Empty until part 1 moves the text in. */
export const PROMPT_ENTRIES: readonly PromptEntry[] = [];

export const PROMPT_CATALOGUE = createCatalogue(PROMPT_ENTRIES);
