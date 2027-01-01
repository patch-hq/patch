// What stays on the account after a recovery and runs on, or is connected to by, the next computer added, lets
// someone outside start a run, or lets an agent act without being asked (spec/10 § Local credentials). Whoever held
// the account may have set any of it up, so the person recovering is shown it.

import type { HooksInterface } from './hooks/types.js';
import { jobFires, type JobsInterface } from './jobs/types.js';
import type { AddressBook } from './jobs/webhook/addresses.js';
import { ACCESS_ROW_LABELS, DEFAULT_AGENT_ACCESS, SETTING_GROUPS } from '@patch/wire/access';
import type { Levels } from './permissions/levels.js';
import { newlyRunEverywhere } from './permissions/runs-everywhere.js';
import type { SharedSettingsService } from './shared-settings/index.js';

/** The names of each kind of thing, under what the kind is called. */
export type LeftByRecovery = Record<string, string[]>;

export function leftByRecovery(from: {
  hooks: Pick<HooksInterface, 'list'>;
  jobs: Pick<JobsInterface, 'list'> & Pick<AddressBook, 'listAddresses'>;
  settings: Pick<SharedSettingsService, 'current'>;
  levels: Pick<Levels, 'list'>;
}): LeftByRecovery {
  const set = from.settings.current();
  const names = (all: { name: string }[]): string[] => all.map((one) => one.name);
  return {
    Hooks: names(from.hooks.list().filter((h) => h.enabled)),
    Jobs: names(from.jobs.list().filter(jobFires)),
    'Webhook addresses': names(from.jobs.listAddresses()),
    'MCP servers': names(set.harnessMcpServers.filter((s) => s.enabled)),
    'Claude Code settings that run a command': newlyRunEverywhere(set.claudeSettingsJson, ''),
    'Agents that run a command': (set.acpAgents ?? []).map((a) =>
      [`${a.label}:`, a.command, ...a.args].join(' '),
    ),
    'Model endpoints': (set.modelEndpoints ?? []).map((e) => `${e.label}: ${e.baseUrl}`),
    'Patch Voice address': set.voiceAppAddress ? [set.voiceAppAddress] : [],
    'Voice devices taken for you': [...set.voiceTrustedDevices],
    'Agent access set to Allow': SETTING_GROUPS.filter(
      (g) => set.agentAccess[g] === 'allow' && DEFAULT_AGENT_ACCESS[g] !== 'allow',
    ).map((g) => ACCESS_ROW_LABELS[g]),
    'Work started by webhooks': set.outsideContent === 'settings' ? ['Use my settings'] : [],
    'Chats allowed more than once': from.levels
      .list()
      .map(
        ({ chatId, groups }) => `${chatId}: ${groups.map((g) => ACCESS_ROW_LABELS[g]).join(', ')}`,
      ),
  };
}
