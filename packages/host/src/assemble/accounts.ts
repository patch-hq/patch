import { join } from 'node:path';
import type { Logger } from 'pino';
import { createAccountService } from '../accounts/accountService.js';
import { claudeProvider } from '../accounts/claudeProvider.js';
import { createClaudeOneShots } from '../accounts/claudeOneShots.js';
import { createAcpHost } from '../acpHost.js';
import { acpProvider } from '../acpProvider.js';
import { CodexAccounts } from '../codexAccounts.js';
import { CodexBackend } from '../codexBackend.js';
import { codexProvider } from '../codexProvider.js';
import { CodexSessions } from '../codexSessions.js';
import { ModelCatalog } from '../modelCatalog.js';
import { ModelEndpointRegistry } from '../modelEndpoints.js';
import { adapterForModel, type ProviderAdapters } from '../providerAdapters.js';
import type { ProviderKeyStore } from '../providerKeys.js';
import { sessionOverRun } from '../providers/claude/runSession.js';
import type { SdkBackend } from '../sdkBackend.js';
import type { ClaudeAccounts, HostSettings, Lifecycle, Port } from './types.js';

export interface AccountsDeps {
  patchHome: string;
  hostId: string;
  logger: Logger;
  lifecycle: Lifecycle;
  settings: HostSettings;
  providerKeys: ProviderKeyStore;
  claudeAccounts: ClaudeAccounts;
  sdkBackend: SdkBackend;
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
  const modelEndpoints = new ModelEndpointRegistry();
  const codexAccounts = new CodexAccounts({
    root: join(patchHome, 'openai'),
    hostId,
    logger,
    onChange: () => {
      d.send(codexAccounts.report());
      d.publishHost();
    },
    // A ChatGPT sign-in run here is the account's, not this host's: it goes
    // to the server, which sends it back to every host (spec/01 § Settings).
    onSignedIn: (requestId, account) =>
      d.send({ type: 'settings.account_signed_in', hostId, requestId, account }),
  });
  d.lifecycle.own('codex accounts', 'edges', () => codexAccounts.close());
  const codexSessions = new CodexSessions(join(patchHome, 'openai-history'), logger);
  const codexBackend = new CodexBackend(codexAccounts, codexSessions, modelEndpoints);
  const acp = createAcpHost({
    hostId,
    patchHome,
    logger,
    settings,
    providerKeys: d.providerKeys,
    send: d.send,
    onChange: d.publishHost,
  });
  const providerAdapters: ProviderAdapters = {
    claude: claudeProvider({
      claude: d.claudeAccounts,
      sdkBackend: d.sdkBackend,
      modelEndpoints,
      claudeHome: d.claudeHome,
    }),
    codex: codexProvider({
      codexAccounts,
      codexBackend,
      strategy: () => settings.accountStrategy.codex,
    }),
    acp: acpProvider({
      acpBackend: acp.backend,
      acpRegistry: acp.registry,
      acpAccounts: acp.accounts,
      route: acp.route,
    }),
  };
  const routed: Pick<SdkBackend, 'run'> = {
    run: (opts) => adapterForModel(providerAdapters, opts.model).run(opts),
  };
  const oneShots = createClaudeOneShots(d.claudeAccounts, () => settings.backgroundAccount, logger);
  return {
    codexAccounts,
    codexSessions,
    modelEndpoints,
    acp,
    providerAdapters,
    routedBackend: {
      ...routed,
      openChatSession: (opts) =>
        adapterForModel(providerAdapters, opts.model).openSession?.(opts) ??
        Promise.resolve(sessionOverRun(routed, opts)),
    } satisfies SdkBackend,
    accountService: createAccountService({
      adapters: providerAdapters,
      claude: d.claudeAccounts,
      codex: codexAccounts,
    }),
    ...oneShots,
    modelCatalog: new ModelCatalog({
      // Not the credit gate: listing models costs nothing, so a usage-limited
      // account must not empty the picker.
      runOnAccountWithCredit: oneShots.runOnAnyAccount,
      onRefreshed: d.onModelsRefreshed,
    }),
  };
}
