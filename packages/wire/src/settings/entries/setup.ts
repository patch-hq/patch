// Setup: where chats run, who can reach them, and how Patch gets your attention.

import { choice, custom, local, toggle } from '../define.js';

const desktopOnly = ['desktop'] as const;
const webAndDesktop = ['web'] as const;
const phoneOnly = ['phone'] as const;

export const SETUP_ENTRIES = {
  'providers-accounts': custom({ label: 'Accounts' }),
  'model-endpoints': custom({ label: 'Model endpoints' }),
  'acp-agents': custom({ label: 'ACP agents' }),

  'server-info': custom({ label: 'This server' }),
  'server-backups': custom({ label: 'Backups' }),
  'server-connection': custom({ label: 'Connection', platforms: webAndDesktop }),
  // Moving the server means running a command on the target computer.
  'server-move': custom({ label: 'Move server', platforms: webAndDesktop }),

  'hosts-list': custom({ label: 'Hosts' }),
  'host-add': custom({ label: 'Add a host' }),
  'host-this-mac': local({ label: 'This Mac', platforms: desktopOnly }),
  'open-at-login': local({ label: 'Open at login', platforms: desktopOnly }),

  'devices-list': custom({ label: 'Devices' }),
  'devices-link': custom({ label: 'Link a device', platforms: phoneOnly }),
  'devices-screens': custom({ label: 'Screens', experimental: 'experimentalScreens' }),
  'devices-tv': custom({ label: 'TV', experimental: 'experimentalScreens' }),
  'share-app-versions-toggle': toggle({
    path: 'shareAppVersions',
    label: "Let chats see each device's app version",
    default: false,
  }),

  'provider-keys': custom({ label: 'Keys' }),

  'mcp-builtin': custom({ label: 'Patch tools' }),
  'mcp-servers': custom({ label: 'Patch MCP servers' }),
  'mcp-claude': custom({ label: 'Claude Code servers' }),

  'notifications-master': custom({ label: 'Notifications' }),
  'notifications-devices': custom({ label: 'Per device' }),
  'send-to-phone-after': choice({
    path: 'sendToPhoneAfter',
    label: 'Send to my phone after',
    options: [
      { value: '1m', label: '1 minute' },
      { value: '5m', label: '5 minutes' },
      { value: 'lock', label: 'Only when I lock' },
    ],
  }),
  'browser-notifications': local({ label: 'Browser notifications', platforms: webAndDesktop }),
  'idle-detection': local({ label: 'Idle detection', platforms: webAndDesktop }),
  'notifications-os-blocked': local({
    label: 'Blocked in system settings',
    platforms: phoneOnly,
  }),
} as const;
