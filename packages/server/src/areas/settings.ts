import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import { attachAccountsRpcBridge } from '../accounts-rpc-bridge.js';
import { defaultKeysDir, platformKeyStore } from '../secrets-key/index.js';
import { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';

/** The surface id settings frames to hosts are sent under. */
export const SETTINGS_SURFACE = 'shared-settings';

/**
 * The account's settings, shared by every host and surface: where they live,
 * how a change reaches hosts, and what the chat index and presence read from them.
 */
export function buildSettingsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
): SharedSettingsService {
  const { log, registry, accountDir, hostLink, connections, presence, chatState } = core;
  const settings = new SharedSettingsService({
    dataDir: accountDir,
    keyStore: platformKeyStore({ accountDir, dataDir: core.serverDir, keysDir: defaultKeysDir() }),
    sendToHost: (hostId, event) => hostLink.sendTo(hostId, SETTINGS_SURFACE, event),
    onlineHostIds: () => hostLink.onlineHostIds(),
    hostProtocol: (hostId) => hostLink.protocolOf(hostId),
    chatHost: (chatId) => chatState.held(chatId)?.hostId,
    broadcast: (event) => void connections.sendToAll(event),
    hostName: (hostId) => registry.hostLabel(hostId),
    hostGone: (hostId) => chatState.hostGonePhrase(hostId, registry.hostLabel(hostId)),
    ...(opts.validateClaudeToken ? { validateClaude: opts.validateClaudeToken } : {}),
    ...(opts.validateOpenAIKey ? { validateOpenAIKey: opts.validateOpenAIKey } : {}),
    ...(opts.keyCheckFetch ? { keyCheckFetch: opts.keyCheckFetch } : {}),
    logger: log.child({ component: 'shared-settings' }),
  });
  presence.readSendToPhoneAfterFrom(() => settings.current().sendToPhoneAfter);
  // A chat stopped on a limit or a sign-in takes its status from the account it ran on.
  chatState.connect({ accountState: (accountId) => settings.accountState(accountId) });
  settings.onAccountStates(() => chatState.accountStatesChanged());
  settings.startCredentialRefresh();

  hostLink.onEvent((event, fromHostId) => settings.handleHostEvent(event, fromHostId));
  hostLink.onHostStatus((hostId, status) => {
    if (status === 'online') settings.hostOnline(hostId);
    else settings.hostOffline(hostId);
  });
  // A host attached before this subscription (an in-process link in tests) is greeted too.
  for (const hostId of hostLink.onlineHostIds()) settings.hostOnline(hostId);

  // A host's own CLI and agents list and reorder the shared accounts over the link.
  const detachAccountsBridge = attachAccountsRpcBridge({
    link: hostLink,
    shared: settings,
    logger: log.child({ component: 'accounts-rpc-bridge' }),
  });
  app.addHook('onClose', async () => {
    detachAccountsBridge();
    settings.close();
  });
  return settings;
}
