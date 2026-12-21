import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import type { ManagerFolderCheck } from '../manager-folder-check.js';
import { registerSettingsRoutes } from '../settings-routes.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { registerWebBotAuthRoutes } from '../web-bot-auth-routes.js';
import { configuredPublicUrl } from '../public-url.js';
import type { CoreArea } from './core.js';

/** The provider accounts and keys the account signs in with on its hosts: ACP agent sign-in, provider keys and Web Bot Auth. */
export function buildAccountsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: { settings: SharedSettingsService; checkManagerFolder: ManagerFolderCheck },
): void {
  const { registry, now, hostLink } = core;
  const { settings } = deps;
  registerSettingsRoutes(app, {
    registry,
    shared: settings,
    ...(opts.exchangeClaudeCode ? { exchangeClaudeCode: opts.exchangeClaudeCode } : {}),
    ...(opts.listenForClaudeSignIn ? { listenForClaudeSignIn: opts.listenForClaudeSignIn } : {}),
    ...(opts.chatgptDevice ? { chatgptDevice: opts.chatgptDevice } : {}),
    ...(opts.mcpOAuth ? { mcpOAuth: opts.mcpOAuth } : {}),
    checkManagerFolder: deps.checkManagerFolder,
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
