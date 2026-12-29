// What stays on the account after a recovery and runs on, or is connected to by, the next computer added, or lets
// someone outside start a run (spec/10 § Local credentials). Whoever held the account may have set any of it up, so
// the person recovering is shown it.

import type { HooksInterface } from './hooks/types.js';
import { jobFires, type JobsInterface } from './jobs/types.js';
import type { AddressBook } from './jobs/webhook/addresses.js';
import { newlyRunEverywhere } from './permissions/runs-everywhere.js';
import type { SharedSettingsService } from './shared-settings/index.js';

/** The names of each kind of thing, under what the kind is called. */
export type LeftByRecovery = Record<string, string[]>;

export function leftByRecovery(from: {
  hooks: Pick<HooksInterface, 'list'>;
  jobs: Pick<JobsInterface, 'list'> & Pick<AddressBook, 'listAddresses'>;
  settings: Pick<SharedSettingsService, 'current'>;
}): LeftByRecovery {
  const { claudeSettingsJson, harnessMcpServers } = from.settings.current();
  const names = (all: { name: string }[]): string[] => all.map((one) => one.name);
  return {
    Hooks: names(from.hooks.list().filter((h) => h.enabled)),
    Jobs: names(from.jobs.list().filter(jobFires)),
    'Webhook addresses': names(from.jobs.listAddresses()),
    'MCP servers': names(harnessMcpServers.filter((s) => s.enabled)),
    'Claude Code settings that run a command': newlyRunEverywhere(claudeSettingsJson, ''),
  };
}
