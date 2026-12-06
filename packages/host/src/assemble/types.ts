import type { bootClaude } from '../bootClaude.js';
import type { createHostSettings } from '../hostSettings.js';
import type { createLifecycle } from '../hostLifecycle.js';
import type { LinkPort } from '../linkPort.js';

/** What every assembly is handed: the host's own settings, lifecycle and link port. */
export type HostSettings = ReturnType<typeof createHostSettings>;
export type Lifecycle = ReturnType<typeof createLifecycle>;
export type ClaudeAccounts = ReturnType<typeof bootClaude>['claudeAccounts'];
export type Port = LinkPort;
