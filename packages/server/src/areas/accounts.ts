import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import { AcpLogins } from '../acp-logins.js';
import { registerSettingsRoutes } from '../settings-routes.js';
import type { SharedSettingsService } from '../shared-settings.js';
import { registerWebBotAuthRoutes } from '../web-bot-auth-routes.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';
import { SETTINGS_SURFACE } from './settings.js';

/** The provider accounts and keys the account signs in with on its hosts: ACP agent sign-in, provider keys and Web Bot Auth. */
export function buildAccountsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: { settings: SharedSettingsService; hub: WsHub },
): void {
  const { registry, now, hostLink } = core;
  const { settings, hub } = deps;
  const acpLogins = new AcpLogins({
    sendToHost: (hostId, event) => hostLink.sendTo(hostId, SETTINGS_SURFACE, event),
    isOnline: (hostId) => hostLink.isOnline(hostId),
    hostCanLogin: (hostId) => hub.hostAcpLogin(hostId),
    hostName: (hostId) => registry.hostName(hostId),
  });
  hostLink.onEvent((event) => acpLogins.observe(event));
  registerSettingsRoutes(app, {
    registry,
    shared: settings,
    acpLogins,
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
  });
}
