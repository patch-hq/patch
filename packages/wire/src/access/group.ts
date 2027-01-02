// The groups agent access is set by, and the levels a person can allow a request at (spec/10 § Agent access).

import { z } from 'zod';

/** What a request belongs to. `screen` is each computer's own setting and `files` is the chat's permission mode: the host decides those two. */
export const GROUPS = ['patch', 'accounts', 'browser', 'devices', 'screen', 'files'] as const;
export const Group = z.enum(GROUPS);
export type Group = z.infer<typeof Group>;

/** The groups the account setting `agentAccess` holds, which the server decides. */
export const SETTING_GROUPS = ['patch', 'accounts', 'browser', 'devices'] as const;
export const SettingGroup = z.enum(SETTING_GROUPS);
export type SettingGroup = z.infer<typeof SettingGroup>;

export const isSettingGroup = (group: Group): group is SettingGroup =>
  (SETTING_GROUPS as readonly string[]).includes(group);

export const ACCESS_SETTINGS = ['off', 'ask', 'allow'] as const;
export const AccessSetting = z.enum(ACCESS_SETTINGS);
export type AccessSetting = z.infer<typeof AccessSetting>;

export const ACCESS_SETTING_LABELS: Record<AccessSetting, string> = {
  off: 'Off',
  ask: 'Ask',
  allow: 'Allow',
};

export const AgentAccess = z
  .object({
    patch: AccessSetting,
    accounts: AccessSetting,
    browser: AccessSetting,
    devices: AccessSetting,
  })
  .strict();
export type AgentAccess = z.infer<typeof AgentAccess>;

export const DEFAULT_AGENT_ACCESS: AgentAccess = {
  patch: 'ask',
  accounts: 'ask',
  browser: 'allow',
  devices: 'allow',
};

/** The rows of Settings → Agent access. */
export const ACCESS_ROW_LABELS: Record<SettingGroup, string> = {
  patch: 'Control Patch',
  accounts: 'Change accounts, keys and devices',
  browser: 'Use my signed-in browser',
  devices: 'Use my phone, speakers and TV',
};

export const CONTROL_PATCH_HINT = 'Extra permission still required for accounts, keys and devices';

/** Asked before `accounts` is set to Allow. */
export const ACCOUNTS_ALLOW_WARNING = {
  title: 'Let agents change accounts, keys and devices without asking?',
  message:
    'Any agent could sign you out, replace keys or add a device, by mistake or because something it read told it to.',
  action: 'Allow',
} as const;

/** How far an Allow reaches beyond the request on the card. */
export const LEVELS = ['chat', 'all-agents', 'job'] as const;
export const Level = z.enum(LEVELS);
export type Level = z.infer<typeof Level>;

/** A wider level a request can be allowed at: the menu item, and how the record says it once chosen. Whoever decides the request lists them; a surface words nothing itself. */
export const LevelOffer = z
  .object({ level: Level, label: z.string().min(1), done: z.string().min(1) })
  .strict();
export type LevelOffer = z.infer<typeof LevelOffer>;

/** Derived for apps and hosts that know only `sensitiveActions`. */
const SENSITIVE_ACTIONS_OF: Record<AccessSetting, 'off' | 'ask' | 'always'> = {
  off: 'off',
  ask: 'ask',
  allow: 'always',
};
export const sensitiveActionsOf = (access: AgentAccess) => SENSITIVE_ACTIONS_OF[access.patch];

/** What a setting from before `agentAccess` becomes. `accounts` is never Allow by this: that is a choice made on its page. */
export function agentAccessFromSensitiveActions(old: 'off' | 'ask' | 'always'): AgentAccess {
  return {
    ...DEFAULT_AGENT_ACCESS,
    patch: old === 'always' ? 'allow' : old,
    accounts: old === 'off' ? 'off' : 'ask',
  };
}

/** Settings only a person on an app may change. A write that names one is refused for every other caller, inside a larger write too. */
export const PERSON_ONLY_SETTINGS: readonly string[] = [
  'agentAccess',
  'permissionModes',
  'permissionModeDefault',
  'outsideContent',
];

/** What `agentAccess` replaced. An app that still writes one is refused with a message to update. */
export const RETIRED_SETTINGS: readonly string[] = ['sensitiveActions', 'agentsControlChats'];

/** `GET /api/permissions/chats/:chatId`: the groups this chat has been given a level for now, which `DELETE /api/permissions/chats/:chatId/:group` undoes. */
export const ChatLevels = z.object({ groups: z.array(SettingGroup) }).strict();
export type ChatLevels = z.infer<typeof ChatLevels>;
