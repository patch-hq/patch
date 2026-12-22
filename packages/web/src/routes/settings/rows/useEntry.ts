// Reading and writing one generic entry against the account's settings.

import { saveSettings, usePreference } from '@patch/client';
import {
  hintOf,
  isDisabled,
  readValue,
  writeValue,
  type GenericEntry,
  type SettingId,
} from '@patch/wire/settings';
import type { SharedSettings } from '@patch/wire';

export interface EntryState<E extends GenericEntry> {
  id: SettingId;
  entry: E;
  settings: SharedSettings;
  value: unknown;
  hint: string | null;
  disabled: boolean;
  /** Save a new value; false when the server refused it (and said so). */
  save(value: unknown): Promise<boolean>;
}

export function useEntry<E extends GenericEntry>(id: SettingId, entry: E): EntryState<E> {
  const settings = usePreference((p) => p);
  return {
    id,
    entry,
    settings,
    value: readValue(entry, settings),
    hint: hintOf(entry, settings),
    disabled: isDisabled(entry, settings),
    save: (value) => saveSettings(entry.label, writeValue(entry, settings, value)),
  };
}
