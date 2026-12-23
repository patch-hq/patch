import { join } from 'node:path';
import type { Logger } from 'pino';
import { createAccountService } from '../accounts/accountService.js';
import { claudeProvider } from '../accounts/claudeProvider.js';
import type { AccountState } from '../accounts/accountState.js';
import { createOneShots } from '../accounts/oneShots.js';
import { createAcpHost } from '../acpHost.js';
import { acpProvider } from '../acpProvider.js';
import { CodexAccounts } from '../codexAccounts.js';
import { CodexBackend } from '../codexBackend.js';
import { codexProvider } from '../codexProvider.js';
import { CodexSessions } from '../codexSessions.js';
import { hostModelSources } from '../hostModelSources.js';
import { ModelCatalog } from '../modelCatalog.js';
import { ModelEndpointRegistry } from '../modelEndpoints.js';
import { adapterForModel, type ProviderAdapters } from '../providerAdapters.js';
import type { ProviderKeyStore } from '../providerKeys.js';
import type { CredentialBroker } from '../credentialBroker.js';
import type { SdkBackend } from '../sdkBackend.js';
import type { ClaudeAccounts, HostSettings, Lifecycle, Port } from './types.js';
import { withFolderTrust, type FolderTrust } from '../folderTrust.js';

export interface AccountsDeps {
  patchHome: string;
  hostId: string;
  logger: Logger;
  lifecycle: Lifecycle;
  settings: HostSettings;
  providerKeys: ProviderKeyStore;
  broker: CredentialBroker;
  claudeAccounts: ClaudeAccounts;
  state: AccountState;
  sdkBackend: SdkBackend;
  folderTrust: FolderTrust;
  claudeHome: string;
  send: Port['send'];
  /** Tell the surfaces this host's description changed. */
  publishHost: () => void;
  /** Tell the surfaces Claude Code's settings changed. */
  /** The model catalogue was refreshed (the Manager's model may now resolve). */
  onModelsRefreshed: () => void;
}

/**
 * The accounts area: every provider's accounts and how a model reaches them
 * (Claude, Codex, ACP agents, model endpoints), the account service over them,
 * the one-shot runners that spend an account's credit, and the model catalogue.
 */
export function assembleAccounts(d: AccountsDeps) {
  const { patchHome, hostId, logger, settings } = d;
  const modelEndpoints = new ModelEndpointRegistry(
    fetch,
    async (id, purpose) => (await d.broker.get('endpointKey', id, { purpose })).value,
  );
  d.claudeAccounts.attachBroker(d.broker);
  const codexAccounts = new CodexAccounts({
    root: join(patchHome, 'openai'),
    hostId,
    logger,
    ledger: d.state.ledger,
    onChange: () => {
      d.send(codexAccounts.report());
      d.publishHost();
    },
    // A ChatGPT sign-in run here is the account's, not this host's: it goes
    // to the server, which sends it back to every host (spec/01 § Settings).
    onSignedIn: (requestId, account) =>
      d.send({ type: 'settings.account_signed_in', hostId, requestId, account }),
  });
  codexAccounts.attachBroker(d.broker);
  d.lifecycle.own('codex accounts', 'edges', () => codexAccounts.close());
  const codexSessions = new CodexSessions(join(patchHome, 'openai-history'));
  const codexBackend = new CodexBackend(codexAccounts, codexSessions, modelEndpoints);
  d.state.directory.register('claude', {
    held: () => d.claudeAccounts.held(),
    strategy: () => settings.accountStrategy.claude,
    elsewhere: (id) => d.claudeAccounts.elsewhere(id),
  });
  d.state.directory.register('codex', {
    held: (scope) => codexAccounts.held(scope),
    strategy: () => settings.accountStrategy.codex,
  });
  const acp = createAcpHost({
    state: d.state,
    hostId,
    patchHome,
    logger,
    settings,
    providerKeys: d.providerKeys,
    accountKey: async (id) => (await d.broker.get('acp', id, { purpose: 'acp agent' })).value,
    send: d.send,
    onChange: d.publishHost,
  });
  const providerAdapters: ProviderAdapters = {
    claude: claudeProvider({
      claude: d.claudeAccounts,
      state: d.state,
      sdkBackend: d.sdkBackend,
      modelEndpoints,
      claudeHome: d.claudeHome,
    }),
    codex: codexProvider({
      codexAccounts,
      codexBackend,
      state: d.state,
    }),
    acp: acpProvider({
      acpBackend: acp.backend,
      acpRegistry: acp.registry,
      acpAccounts: acp.accounts,
      state: d.state,
    }),
  };
  const oneShots = createOneShots({
    claude: d.claudeAccounts,
    state: d.state,
    backgroundAccount: () => settings.backgroundAccount,
    logger,
  });
  return {
    codexAccounts,
    codexSessions,
    modelEndpoints,
    acp,
    providerAdapters,
    routedBackend: withFolderTrust(
      {
        run: (opts) => adapterForModel(providerAdapters, opts.model).run(opts),
        openChatSession: (opts) =>
          adapterForModel(providerAdapters, opts.model).openChatSession(opts),
      },
      d.folderTrust,
    ),
    accountService: createAccountService({
      adapters: providerAdapters,
      state: d.state,
      claude: d.claudeAccounts,
      codex: codexAccounts,
      logger,
    }),
    ...oneShots,
    modelCatalog: new ModelCatalog({
      sources: hostModelSources({
        // Not the credit gate: listing models costs nothing, so a usage-limited
        // account must not empty the picker.
        runOnAccountWithCredit: oneShots.runOnAnyAccount,
        claudeCredentialedIds: () => d.claudeAccounts.credentialedIds(),
        codexAccounts,
        modelEndpoints,
        acpRegistry: acp.registry,
      }),
      onRefreshed: d.onModelsRefreshed,
    }),
  };
}
