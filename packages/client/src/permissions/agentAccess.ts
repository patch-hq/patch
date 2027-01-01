// Settings → Agent access (spec/10 § Agent access), as every app draws it. The server owns the settings; a control
// shows the saved value until the server confirms a change, and a refusal leaves it where it was.

import { AGENT_ACCESS_PROTOCOL } from '@patch/wire';
import {
  ACCESS_ROW_LABELS,
  ACCESS_SETTINGS,
  ACCESS_SETTING_LABELS,
  ACCOUNTS_ALLOW_WARNING,
  SETTING_GROUPS,
  type AccessSetting,
  type SettingGroup,
} from '@patch/wire/access';
import { usePresenceStore } from '../stores/presenceStore.js';
import { saveSettings } from '../stores/settingsWrite.js';
import { usePreference, usePreferencesStore } from '../stores/preferencesStore.js';

export interface AccessRow {
  group: SettingGroup;
  label: string;
  value: AccessSetting;
}

export const ACCESS_CHOICES = ACCESS_SETTINGS.map((value) => ({
  value,
  label: ACCESS_SETTING_LABELS[value],
}));

/** The four rows, and whether the server is too old to have them. */
export function useAgentAccess(): { rows: readonly AccessRow[]; tooOld: boolean } {
  const access = usePreference((p) => p.agentAccess);
  const tooOld = usePresenceStore(
    (s) => s.serverProtocol !== null && s.serverProtocol < AGENT_ACCESS_PROTOCOL,
  );
  return {
    rows: SETTING_GROUPS.map((group) => ({
      group,
      label: ACCESS_ROW_LABELS[group],
      value: access[group],
    })),
    tooOld,
  };
}

/**
 * Change one row. Allow on Accounts is put to the person first (`ask` says yes or no), and a no changes nothing.
 * The device check for a widening is the server's and rides on the save.
 */
export async function setAgentAccess(
  group: SettingGroup,
  value: AccessSetting,
  ask: (warning: typeof ACCOUNTS_ALLOW_WARNING) => Promise<boolean>,
): Promise<boolean> {
  const current = usePreferencesStore.getState().preferences?.agentAccess;
  if (current === undefined || current[group] === value) return true;
  if (group === 'accounts' && value === 'allow' && !(await ask(ACCOUNTS_ALLOW_WARNING)))
    return false;
  return saveSettings(ACCESS_ROW_LABELS[group], { agentAccess: { ...current, [group]: value } });
}
