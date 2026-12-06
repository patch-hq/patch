// Claude on this host at boot: its credential, the backend that runs a turn (real or the test
// mock), the accounts a turn can run on, and the Bedrock spend every run reports.

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { ClaudeAccounts } from './accounts/claudeAccounts.js';
import { seedPatchStore, type LoadClaudeOAuthOptions } from '@patch/auth';
import { bootstrapClaudeOAuth } from './registration.js';
import type { HostConfig } from './config.js';
import type { HostLifecycle } from './hostLifecycle.js';
import {
  createMockSdkBackend,
  createRealSdkBackend,
  type SdkBackend,
  type VoiceTurnBackend,
} from './sdkBackend.js';
import { withBedrockSpend } from './bedrockAccounts.js';

export interface BootClaudeDeps {
  config: HostConfig;
  logger: Logger;
  lifecycle: HostLifecycle;
  hostId: string;
  emit: (event: WireEvent) => void;
}

export function bootClaude(d: BootClaudeDeps) {
  const { config, logger } = d;
  // The credential store sits in the host's own state dir, so tests stay off the developer's real home.
  const oauthOpts: LoadClaudeOAuthOptions = {
    storePath: join(config.patchHome, 'claude-oauth.json'),
    ...(config.claudeCredentialsPath !== undefined ? { path: config.claudeCredentialsPath } : {}),
  };
  // First boot only: adopt whatever Claude Code left on this host, so the credential is something
  // patch can revoke from Settings. A no-op once the store exists, even when deliberately empty,
  // which is what makes a disconnect survive a restart.
  try {
    if (seedPatchStore(oauthOpts)) {
      logger.info({}, 'patch-daemon: seeded credential store from host credential');
    }
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'patch-daemon: credential store seed failed');
  }
  const oauth = bootstrapClaudeOAuth(oauthOpts);
  if (oauth.error) {
    // Not an error yet: a new host's accounts arrive in the first settings snapshot, after
    // which a still-missing credential is reported.
    logger.warn(
      { err: oauth.error },
      'patch-daemon: Claude OAuth not ready; waiting for the first account sync',
    );
  } else {
    logger.info({ source: oauth.credentials?.sourcePath }, 'patch-daemon: Claude OAuth loaded');
  }

  // The mock writes a real transcript into the projects root the history reader reads.
  const mockDelay = process.env['PATCH_MOCK_TURN_DELAY_MS'];
  const rawSdkBackend: SdkBackend & VoiceTurnBackend =
    config.sdkBackend === 'real'
      ? createRealSdkBackend()
      : createMockSdkBackend({
          claudeProjectsRoot: config.claudeProjectsRoot,
          // A genuine working window per turn, abortable, so stop-a-running-query is exercisable.
          turnDelayMs: mockDelay !== undefined && mockDelay !== '' ? Number(mockDelay) : 2_500,
        });
  logger.info({ backend: config.sdkBackend }, 'patch-daemon: SDK backend selected');
  const claudeAccounts = new ClaudeAccounts({
    logger,
    lifecycle: d.lifecycle,
    oauthOpts,
    patchHome: config.patchHome,
    sdkBackend: config.sdkBackend,
    claudeCredentialsPath: config.claudeCredentialsPath,
    credentialOk: oauth.error === undefined,
  });
  // Every run on a Bedrock account reports what it cost; the server keeps the month's spend, and
  // the spend still owed counts against the cap so the next turn does not start past it.
  const sdkBackend: SdkBackend = withBedrockSpend(
    rawSdkBackend,
    (accountId, costUsd) => {
      d.emit({
        type: 'host.account_spend',
        hostId: d.hostId,
        accountId,
        costUsd,
        at: Date.now(),
        spendId: randomUUID(),
      });
      claudeAccounts.syncCaps();
    },
    (accountId) => claudeAccounts.bedrockRemainingUsd(accountId),
  );
  return { oauth, rawSdkBackend, sdkBackend, claudeAccounts };
}
