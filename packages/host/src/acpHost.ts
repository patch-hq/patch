// The ACP agents this host offers: accounts, registry and turn backend. An agent's credential is its first ACP account, else a shared provider key.

import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { readAccountExhaustion, writeAccountExhaustion } from './accountAvailabilityStore.js';
import { AcpAccounts, type AcpRoute } from './acpAccounts.js';
import { AcpBackend } from './acpBackend.js';
import { ACP_BACKEND_ID, AcpRegistry } from './acpRegistry.js';
import type { HostSettings } from './hostSettings.js';
import type { ProviderKeyStore } from './providerKeys.js';
import { VERSION } from './version.js';

export interface AcpHostDeps {
  hostId: string;
  patchHome: string;
  logger: Logger;
  settings: Pick<HostSettings, 'accountStrategy'>;
  providerKeys: Pick<ProviderKeyStore, 'get'>;
  send: (event: WireEvent) => void;
  /** The configured agents or their state changed. */
  onChange: () => void;
}

export function createAcpHost(d: AcpHostDeps) {
  const { logger } = d;
  // What an agent said about each account is reported to the server, which derives the
  // account's state from it, and kept across a restart like Claude's.
  const availabilityPath = join(d.patchHome, 'acp-account-availability.json');
  const accounts: AcpAccounts = new AcpAccounts({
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
  /** Which account a turn on this agent runs on: the shared order and the agent's strategy, or a chat's lock, which the shared limit behaviour never moves. */
  const route = (agentId: string, preferred?: string): AcpRoute => ({
    strategy: d.settings.accountStrategy.acp?.[agentId] ?? 'priority',
    ...(preferred !== undefined ? { preferred } : {}),
  });
  const registry = new AcpRegistry({
    providerKey: (id) => d.providerKeys.get(id),
    accountKey: (agentId, accountId) =>
      accountId !== undefined
        ? accounts.get(accountId)?.apiKey
        : accounts.resolve(agentId, route(agentId))?.apiKey,
    baseEnv: () => ({ ...process.env }),
    scratchDir: join(d.patchHome, 'acp-probe'),
    clientVersion: VERSION,
    onChange: d.onChange,
  });
  const backend = new AcpBackend(registry, VERSION, {
    signedOut: (accountId, reason) => {
      accounts.markSignedOut(accountId, reason);
      logger.warn(
        { accountId },
        'ACP account refused as signed out — skipped until it has a new key',
      );
      d.onChange();
    },
    worked: (accountId) => accounts.noteWorked(accountId),
  });
  return { accounts, registry, backend, route, changed: d.onChange };
}
