// The ACP agents this host offers: accounts, registry and turn backend. An agent's credential is its first ACP account, else a shared provider key.

import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { AccountState } from './accounts/accountState.js';
import { AcpAccounts } from './acpAccounts.js';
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
  state: AccountState;
  providerKeys: Pick<ProviderKeyStore, 'get' | 'keyRev'>;
  /** One ACP account's key, from the server. */
  accountKey: (accountId: string) => Promise<string>;
  send: (event: WireEvent) => void;
  /** The configured agents or their state changed. */
  onChange: () => void;
}

export function createAcpHost(d: AcpHostDeps) {
  const { logger } = d;
  const accounts: AcpAccounts = new AcpAccounts(d.state.ledger, () =>
    d.send(accounts.report(d.hostId, ACP_BACKEND_ID)),
  );
  d.state.directory.register('acp', {
    held: (scope) => accounts.held(scope),
    strategy: (scope) => d.settings.accountStrategy.acp?.[scope.split(':')[1]!] ?? 'priority',
  });
  /** The account a turn of this agent would run on now. */
  const startsOn = (agentId: string): string | undefined => {
    const choice = d.state.chooser.choose({ scope: `acp:${agentId}` });
    return 'account' in choice ? choice.account.id : undefined;
  };
  const registry = new AcpRegistry({
    providerKey: (id) => d.providerKeys.get(id, 'acp agent'),
    accountKey: async (agentId, accountId) => {
      const id = accountId ?? startsOn(agentId);
      return id !== undefined && accounts.get(id) ? d.accountKey(id) : undefined;
    },
    keyRev: (agentId, providerKey) => {
      if (providerKey !== undefined) return d.providerKeys.keyRev(providerKey) ?? '';
      const id = startsOn(agentId);
      return (id !== undefined ? accounts.get(id)?.rev : undefined) ?? '';
    },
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
  return { accounts, registry, backend, changed: d.onChange };
}
