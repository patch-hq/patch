// The ACP agents this host offers: the accounts they run on, the registry of installed agents,
// the backend that runs a turn on one, and their sign-ins. Which agents exist is the shared
// `acpAgents` setting over the built-in list; an agent's credential is its first ACP account,
// else a shared provider key, else the agent's own sign-in on this host.

import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { readAccountExhaustion, writeAccountExhaustion } from './accountAvailabilityStore.js';
import { AcpAccounts, type AcpRoute } from './acpAccounts.js';
import { AcpBackend } from './acpBackend.js';
import { createAcpLogins } from './acpLogins.js';
import { ACP_BACKEND_ID, AcpRegistry } from './acpRegistry.js';
import type { HostSettings } from './hostSettings.js';
import type { ProviderKeyStore } from './providerKeys.js';
import { VERSION } from './version.js';

export interface AcpHostDeps {
  hostId: string;
  patchHome: string;
  logger: Logger;
  settings: Pick<HostSettings, 'accountStrategy' | 'hostName'>;
  providerKeys: Pick<ProviderKeyStore, 'get'>;
  send: (event: WireEvent) => void;
  /** An agent's sign-in state or the configured list changed. */
  onChange: () => void;
}

export function createAcpHost(d: AcpHostDeps) {
  const { logger } = d;
  // What an agent said about each account is reported to the server, which derives the
  // account's state from it, and kept across a restart like Claude's.
  const availabilityPath = join(d.patchHome, 'acp-account-availability.json');
  const accounts: AcpAccounts = new AcpAccounts({
    hostId: d.hostId,
    initial: readAccountExhaustion(availabilityPath),
    onChange: (entries) => {
      try {
        writeAccountExhaustion(availabilityPath, entries);
      } catch (err) {
        logger.error(
          { err: (err as Error).message },
          'ACP account refusals could not be saved; they hold until the host restarts',
        );
      }
      d.send(accounts.report(d.hostId, ACP_BACKEND_ID));
    },
  });
  /** Which account a turn runs on: the shared order and strategy, or a chat's lock, which the shared limit behaviour never moves. */
  const route = (preferred?: string): AcpRoute => ({
    strategy: d.settings.accountStrategy.acp ?? 'priority',
    ...(preferred !== undefined ? { preferred } : {}),
  });
  const registry = new AcpRegistry({
    providerKey: (id) => d.providerKeys.get(id),
    accountKey: (agentId, accountId) =>
      accountId !== undefined
        ? accounts.get(accountId)?.apiKey
        : accounts.resolve(agentId, route())?.apiKey,
    baseEnv: () => ({ ...process.env }),
    scratchDir: join(d.patchHome, 'acp-probe'),
    clientVersion: VERSION,
    onChange: () => changed(),
  });
  const backend = new AcpBackend(registry, VERSION, {
    signedOut: (accountId, reason) => {
      accounts.markSignedOut(accountId, reason);
      logger.warn(
        { accountId },
        'ACP account refused as signed out — skipped until it has a new key',
      );
      changed();
    },
    worked: (accountId) => accounts.noteWorked(accountId),
  });
  const logins = createAcpLogins({
    hostId: d.hostId,
    hostName: () => d.settings.hostName,
    registry,
    accounts,
    logger,
  });
  function changed(): void {
    logins.note();
    d.onChange();
  }
  return { accounts, registry, backend, route, logins, changed };
}
