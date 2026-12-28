import type { FastifyInstance } from 'fastify';
import { attachAccountsRpcBridge } from '../accounts-rpc-bridge.js';
import type { BuildOptions } from '../app.js';
import { registerSettingsRoutes } from '../settings-routes.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { registerWebBotAuthRoutes } from '../web-bot-auth-routes.js';
import { configuredPublicUrl } from '../public-url.js';
import type { CoreArea } from './core.js';
import type { PermissionsArea } from './permissions.js';

/** The provider accounts and keys the account signs in with on its hosts: ACP agent sign-in, provider keys and Web Bot Auth. */
export function buildAccountsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: { settings: SharedSettingsService; permissions: PermissionsArea },
): void {
  const { registry, now, hostLink } = core;
  const { settings } = deps;
  // A host's own CLI and agents list and reorder the shared accounts over the link.
  const detachAccountsBridge = attachAccountsRpcBridge({
    link: hostLink,
    shared: settings,
    permissions: deps.permissions.permissions,
    logger: core.log.child({ component: 'accounts-rpc-bridge' }),
  });
  app.addHook('onClose', async () => detachAccountsBridge());
  registerSettingsRoutes(app, {
    registry,
    shared: settings,
    ...(opts.exchangeClaudeCode ? { exchangeClaudeCode: opts.exchangeClaudeCode } : {}),
    ...(opts.listenForClaudeSignIn ? { listenForClaudeSignIn: opts.listenForClaudeSignIn } : {}),
    ...(opts.chatgptDevice ? { chatgptDevice: opts.chatgptDevice } : {}),
    ...(opts.mcpOAuth ? { mcpOAuth: opts.mcpOAuth } : {}),
    now,
  });
  registerWebBotAuthRoutes(app, {
    hostLink,
    registry,
    settings: () => settings.current(),
    keyB64: () => settings.webBotAuthKey(),
    publicUrl: configuredPublicUrl,
  });
}
