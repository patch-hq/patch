// Settings → Agent access (spec/10 § Agent access), as every app draws it. The server owns the settings; a control
// shows the saved value until the server confirms a change, and a refusal leaves it where it was.

import {
  AGENT_ACCESS_PROTOCOL,
  PERMISSION_MODE_COPY,
  PROVIDERS,
  permissionModesForProviders,
  type PermissionMode,
} from '@patch/wire';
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

/** In place of the screen rows when no computer has screen control. */
export const NO_SCREENS = 'No computer has screen control';

export interface NewChatModeRow {
  provider: string;
  label: string;
  value: PermissionMode;
  options: readonly { value: PermissionMode; label: string }[];
}

/** The mode a provider's new chats start in when none is set: Auto where it has one, else Ask first. */
export const startMode = (provider: string): PermissionMode =>
  permissionModesForProviders([provider]).includes('auto') ? 'auto' : 'default';

/** Files and commands in new chats: a row for each provider that is connected, with the modes it can run. */
export function useNewChatModes(): readonly NewChatModeRow[] {
  const modes = usePreference((p) => p.permissionModes);
  const secrets = usePreferencesStore((s) => s.shared?.secrets);
  return PROVIDERS.filter(
    (p) => p.accountsKey === null || (secrets?.[p.accountsKey] ?? []).some((a) => a.connected),
  ).map((p) => ({
    provider: p.id,
    label: p.label,
    value: modes[p.id] ?? startMode(p.id),
    options: permissionModesForProviders([p.id]).map((value) => ({
      value,
      label: PERMISSION_MODE_COPY[value].label,
    })),
  }));
}

export function setNewChatMode(row: NewChatModeRow, value: PermissionMode): Promise<boolean> {
  const current = usePreferencesStore.getState().preferences?.permissionModes ?? {};
  return saveSettings(row.label, { permissionModes: { ...current, [row.provider]: value } });
}
