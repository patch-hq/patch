import type { ExperimentalFeatureKey } from '@patch/wire';

// The Settings pages, in nav order (design/settings-redesign). Each has its
// own address, /settings/<id>.

export type SettingsPageId =
  | 'providers'
  | 'chats'
  | 'agent'
  | 'mcp'
  | 'provider-settings'
  | 'memories'
  | 'prompts'
  | 'manager'
  | 'goals'
  | 'jobs'
  | 'dictation'
  | 'meetings'
  | 'voice'
  | 'hooks'
  | 'computer'
  | 'server'
  | 'hosts'
  | 'identity'
  | 'services'
  | 'notifications'
  | 'devices'
  | 'shortcuts'
  | 'experimental'
  | 'updates'
  | 'bugs'
  | 'report'
  | 'account';

/** Expert pages, folded away in the nav until asked for. */
export const ADVANCED_GROUP = 'Advanced';

export const SETTINGS_PAGES: { id: SettingsPageId; title: string; group: string }[] = [
  { id: 'providers', title: 'Providers', group: 'Setup' },
  { id: 'server', title: 'Server', group: 'Setup' },
  { id: 'hosts', title: 'Hosts', group: 'Setup' },
  { id: 'devices', title: 'Linked devices', group: 'Setup' },
  { id: 'services', title: 'Connected services', group: 'Setup' },
  { id: 'mcp', title: 'Tools (MCP)', group: 'Setup' },
  { id: 'notifications', title: 'Notifications', group: 'Setup' },
  { id: 'agent', title: 'Agent', group: 'Agents' },
  { id: 'chats', title: 'Chats', group: 'Agents' },
  { id: 'goals', title: 'Goals', group: 'Agents' },
  { id: 'jobs', title: 'Jobs', group: 'Agents' },
  { id: 'memories', title: 'Memories', group: 'Agents' },
  { id: 'prompts', title: 'Prompts', group: 'Agents' },
  { id: 'manager', title: 'Manager', group: 'Agents' },
  { id: 'voice', title: 'Voice calls', group: 'Voice' },
  { id: 'dictation', title: 'Dictation', group: 'Voice' },
  { id: 'meetings', title: 'Meetings', group: 'Voice' },
  { id: 'provider-settings', title: 'Provider settings', group: ADVANCED_GROUP },
  { id: 'hooks', title: 'Hooks', group: ADVANCED_GROUP },
  { id: 'computer', title: 'Computer use', group: ADVANCED_GROUP },
  { id: 'identity', title: 'Agent identity', group: ADVANCED_GROUP },
  { id: 'shortcuts', title: 'Shortcuts', group: 'App' },
  { id: 'updates', title: 'Updates', group: 'App' },
  { id: 'experimental', title: 'Experimental features', group: 'App' },
  { id: 'bugs', title: 'Bug reports', group: 'App' },
  { id: 'report', title: 'Report a problem', group: 'App' },
  { id: 'account', title: 'Account', group: 'App' },
];

/** Old addresses that still land somewhere: AI accounts became Providers. */
export const SETTINGS_PAGE_ALIASES: Readonly<Record<string, SettingsPageId>> = {
  usage: 'providers',
};

/** The page `/settings` itself shows beside the nav on a wide screen. */
export const DEFAULT_SETTINGS_PAGE: SettingsPageId = 'providers';

/** Pages that only exist while their switch in Settings → Experimental features is on. */
export const EXPERIMENTAL_SETTINGS_PAGES: Readonly<
  Partial<Record<SettingsPageId, ExperimentalFeatureKey>>
> = {
  manager: 'experimentalManager',
  voice: 'experimentalCalls',
  hooks: 'experimentalHooks',
  meetings: 'experimentalMeetings',
  computer: 'experimentalComputerUse',
};

export function visibleSettingsPages(
  on: Readonly<Record<ExperimentalFeatureKey, boolean>>,
): typeof SETTINGS_PAGES {
  return SETTINGS_PAGES.filter((p) => {
    const key = EXPERIMENTAL_SETTINGS_PAGES[p.id];
    return key === undefined || on[key];
  });
}
