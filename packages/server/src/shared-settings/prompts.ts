import {
  deriveLegacyFields,
  migrateLegacyFields,
  PROMPT_MIGRATION_VERSION,
} from '../prompt-overrides.js';
import { existsSync } from 'node:fs';
import { PROMPT_CATALOGUE, type PromptCatalogue } from '@patch/wire';
import { type SettingsStore } from './store.js';

export function catalogue(store: SettingsStore): PromptCatalogue {
  return store.opts.promptCatalogue ?? PROMPT_CATALOGUE;
}

export function clock(store: SettingsStore): number {
  return store.opts.now ? store.opts.now() : Date.now();
}

/**
 * The move of the legacy prompt settings into `promptOverrides` (BUILD-PLAN § 1, "The
 * migration"). The first start after the catalogue lands does the move and records
 * `promptMigration` in settings-state.json. The file keeps the legacy fields, written from the
 * overrides, so an older server can still read it; so on every later start a legacy field that
 * differs from what the overrides say can only have been written by an older server, and is moved
 * in the same way (an override already present always wins).
 */
export function migratePrompts(store: SettingsStore, done: number): void {
  const before = JSON.stringify(store.settings);
  const promptOverrides = migrateLegacyFields(
    store.settings,
    store.settings.promptOverrides,
    clock(store),
    catalogue(store),
  );
  store.settings = { ...store.settings, promptOverrides, ...deriveLegacyFields(promptOverrides) };
  const changed = JSON.stringify(store.settings) !== before;
  if (changed) store.version += 1;
  // A fresh data folder has nothing to migrate and writes nothing until the first real save.
  if (changed || (done < PROMPT_MIGRATION_VERSION && existsSync(store.settingsPath))) {
    store.persist({ secrets: false });
    if (changed)
      store.opts.logger?.info('shared settings: prompt settings moved into promptOverrides');
  }
}
