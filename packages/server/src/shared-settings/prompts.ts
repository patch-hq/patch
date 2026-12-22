import { PROMPT_CATALOGUE, type PromptCatalogue } from '@patch/wire';
import { type SettingsStore } from './store.js';

export function catalogue(store: SettingsStore): PromptCatalogue {
  return store.opts.promptCatalogue ?? PROMPT_CATALOGUE;
}
