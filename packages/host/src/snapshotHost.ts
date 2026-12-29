import type { Logger } from 'pino';
import type { HostSettings } from './hostSettings.js';
import type { SpecialThreadsHost } from './specialThreadsHost.js';
import type { Harness } from './harness.js';
import type { VoiceHost } from './speech/voiceHost.js';
import { cutoffMs } from './cleanup.js';
import { applyOwnSettings, ownConfigFile, type OwnConfigFile } from './providerSettings.js';
import { type ProviderAdapters } from './providerAdapters.js';
import { AcpRegistry } from './acpRegistry.js';
import { AcpAccounts } from './acpAccounts.js';
import { CodexAccounts } from './codexAccounts.js';
import { setMcpCredentials, setMcpServerSource } from './mcpClient.js';
import type { CredentialBroker } from './credentialBroker.js';
import { ModelEndpointRegistry } from './modelEndpoints.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Daemon } from './chatRunner.js';
import type { WireEvent } from '@patch/wire';
import {
  type SettingsSnapshotEvent,
  type OwnSetting,
  PROVIDERS,
  type ProviderDescriptor,
  type HarnessId,
  acpSettingsId,
  type HeldCredentials,
  type ProviderAccountsKey,
  ACCOUNT_PROVIDERS,
  type SharedSettings,
} from '@patch/wire';
import { ClaudeAccounts } from './accounts/claudeAccounts.js';
import { ModelCatalog } from './modelCatalog.js';
import { HostStateStore } from './hostState.js';
import { runHostMigrations } from './hostMigrations.js';
import { createSharedSettingsApplier } from './sharedSettingsTable.js';
import { ProviderKeyStore } from './providerKeys.js';
import { overlayClaudeSettings } from './claudeSettingsOverlay.js';
import type { ClaudeAccountEnv } from './claudeAccountEnv.js';

// Applying the account's settings snapshot (the table is sharedSettingsTable.ts).

export interface SnapshotHostDeps {
  hostId: string;
  logger: Logger;
  patchHome: string;
  /** `~/.claude`, where Claude Code's settings.json lives. */
  claudeHome: string;
  claudeAccountEnv: ClaudeAccountEnv;
  settings: HostSettings;
  hostStateStore: HostStateStore;
  providerKeys: ProviderKeyStore;
  broker: CredentialBroker;
  acpAccounts: AcpAccounts;
  acpRegistry: AcpRegistry;
  claudeAccounts: ClaudeAccounts;
  codexAccounts: CodexAccounts;
  modelCatalog: ModelCatalog;
  modelEndpoints: ModelEndpointRegistry;
  providerAdapters: ProviderAdapters;
  webBotAuth: Parameters<typeof createSharedSettingsApplier>[0]['webBotAuth'];
  setDefaultModel: (model: string) => void;
  specialThreads: Pick<SpecialThreadsHost, 'applyModel'>;
  harness: Pick<Harness, 'apply' | 'refreshMcpTools'>;
  voice: Pick<VoiceHost, 'speech' | 'logGaps'>;
  daemon: () => Daemon;
  onAcpChange: () => void;
  noteSnapshotApplied: () => boolean;
  send: (event: WireEvent) => void;
  publish: () => void;
}

export function createSnapshotHost(d: SnapshotHostDeps) {
  const { logger, settings, hostStateStore, providerKeys, acpAccounts, acpRegistry } = d;
  const { claudeAccounts, codexAccounts, modelCatalog, modelEndpoints, providerAdapters } = d;
  const { webBotAuth, setDefaultModel, specialThreads, harness, voice } = d;
  let endpointKeys: Record<string, string> | undefined;
  let cleanupRan = false;
  let mcpCredentialsHeld: string | undefined;
  let voiceGapsLogged = false;

  /** Apply one `settings.snapshot`: each part on its own, failures named in the returned error. */
  const warmModelCatalog = (when: string): void => {
    void modelCatalog.read().then(({ errors }) => {
      for (const e of errors)
        logger.warn({ backend: e.backend, err: e.message }, `model list failed on ${when}`);
    });
  };
  // Where each provider's shared accounts go, keyed like the shared settings' lists (`accountsKey`).
  const sharedAccountStores: {
    [K in ProviderAccountsKey]: (accounts: HeldCredentials[K]) => void | Promise<void>;
  } = {
    claude: (accounts) => claudeAccounts.applyShared(accounts),
    codex: (accounts) => codexAccounts.applyShared(accounts),
  };
  /** Write each provider's chosen settings into its own files; throws naming every file that failed, after writing the rest. */
  const applyProviderOwnSettings = (shared: SharedSettings): void => {
    const failed: string[] = [];
    const apply = (
      label: string,
      files: OwnConfigFile[],
      format: 'json' | 'toml',
      settings: readonly OwnSetting[],
      chosen: Record<string, number> | undefined,
    ): void => {
      try {
        const written = applyOwnSettings(files, format, settings, chosen).filter(
          (w) => w.written.length > 0,
        );
        if (written.length > 0)
          logger.info({ written }, `${label}'s own settings written from Settings`);
      } catch (err) {
        failed.push(`${label}: ${(err as Error).message}`);
      }
    };
    for (const provider of PROVIDERS as readonly ProviderDescriptor[]) {
      if (provider.ownConfigFormat === undefined || provider.settings.length === 0) continue;
      apply(
        provider.label,
        providerAdapters[provider.id as HarnessId].ownConfigs(),
        provider.ownConfigFormat,
        provider.settings,
        shared.providerSettings[provider.id],
      );
    }
    for (const agent of acpRegistry.installed()) {
      const own = agent.ownSettings;
      if (!own) continue;
      const home = (own.homeEnv !== undefined ? process.env[own.homeEnv] : undefined) || homedir();
      apply(
        agent.label,
        [ownConfigFile(join(home, own.file))],
        'json',
        own.settings,
        shared.providerSettings[acpSettingsId(agent.id)],
      );
    }
    if (failed.length > 0) throw new Error(`could not be written: ${failed.join('; ')}`);
  };
  const applySharedHostSettings = createSharedSettingsApplier({
    settings,
    logger,
    store: hostStateStore,
    daemon: d.daemon,
    webBotAuth,
    useWhisperModel: (model) => voice.speech()?.stt.current().useModel?.(model),
    applyEndpoints: (shared) => modelEndpoints.apply(shared.modelEndpoints, endpointKeys),
    acpRegistry,
    setDefaultModel,
    applySpecialThreadModel: () => specialThreads.applyModel(),
    applyHarnessConfig: () => harness.apply(),
    refreshMcpTools: () => void harness.refreshMcpTools(),
    applySpeechEngine: () => voice.speech()?.stt.repick(),
    logVoiceGaps: voice.logGaps,
  });
  // Once per host start, on the first settings snapshot (which carries the periods).
  const runStartupCleanup = (settings: {
    cleanupPeriodDays: number;
    archivedSessionHistoryDays: number;
  }): void => {
    const { cleanupPeriodDays, archivedSessionHistoryDays } = settings;
    const valid = (days: number): boolean => Number.isInteger(days) && days >= 1;
    if (cleanupPeriodDays === 0) {
      logger.info('startup cleanup off: cleanupPeriodDays is 0 (never)');
    } else if (!valid(cleanupPeriodDays)) {
      logger.error(
        { period: cleanupPeriodDays },
        'startup cleanup skipped: server sent no valid cleanupPeriodDays',
      );
    }
    if (archivedSessionHistoryDays === 0) {
      logger.info('startup session history clear off: archivedSessionHistoryDays is 0 (forever)');
    } else if (!valid(archivedSessionHistoryDays)) {
      logger.error(
        { period: archivedSessionHistoryDays },
        'startup session history clear skipped: server sent no valid archivedSessionHistoryDays',
      );
    }
    const oldChats = valid(cleanupPeriodDays);
    const history = valid(archivedSessionHistoryDays);
    if (!oldChats && !history) return;
    // One after the other: a chat the first removes has no session data left for the second to visit.
    void (async () => {
      const daemon = d.daemon();
      if (oldChats) {
        try {
          const r = await daemon.cleanup.cleanupOldData(cutoffMs(Date.now(), cleanupPeriodDays));
          logger.info(
            {
              chats: r.chats.length,
              worktrees: r.worktrees.removed.length,
              kept: r.worktrees.kept.length,
            },
            'startup cleanup done',
          );
        } catch (err) {
          logger.error({ err }, 'startup cleanup failed');
        }
      }
      if (history) {
        try {
          const r = await daemon.sessionHistory.clearArchivedBefore(
            cutoffMs(Date.now(), archivedSessionHistoryDays),
          );
          logger.info(
            { bytesFreed: r.bytesFreed, chats: r.chatsCleared, skipped: r.skipped.length },
            'startup session history clear done',
          );
        } catch (err) {
          logger.error({ err }, 'startup session history clear failed');
        }
      }
    })();
  };
  const applySnapshot = async (snapshot: SettingsSnapshotEvent): Promise<string | undefined> => {
    const { held } = snapshot;
    // A server that sends the credentials themselves is older than this host can work with.
    if (!held) {
      const reason = 'the server is too old for this host: update the server';
      logger.error({ version: snapshot.version }, `shared settings: not applied, ${reason}`);
      return reason;
    }
    const errors: string[] = [];
    const part = async (name: string, run: () => void | Promise<void>): Promise<void> => {
      try {
        await run();
      } catch (err) {
        errors.push(`${name}: ${(err as Error).message}`);
        logger.error(
          { part: name, err: (err as Error).message },
          'shared settings: part not applied',
        );
      }
    };
    // Provider keys go first: a speech engine named in the settings is checked
    // against the keys this snapshot names, so they must already be known.
    await part('provider keys', () =>
      providerKeys.replaceAll(held.providerKeys, held.anthropicWorkspaceId),
    );
    // Before the settings, which apply the endpoints the keys belong to.
    await part('model endpoint keys', () => {
      endpointKeys = Object.fromEntries((held.endpointKeys ?? []).map((k) => [k.id, k.rev]));
    });
    await part('MCP sign-ins', () => {
      setMcpServerSource(
        async (name) => (await d.broker.get('mcpServer', name, { purpose: 'mcp server' })).value,
      );
      setMcpCredentials(
        held.mcp ?? [],
        async (id) => (await d.broker.get('mcp', id, { purpose: 'mcp server' })).value,
      );
      // Servers are first read once their credentials are known, and again whenever those change.
      const now = JSON.stringify(held.mcp ?? []);
      if (now !== mcpCredentialsHeld) {
        mcpCredentialsHeld = now;
        void harness.refreshMcpTools();
      }
    });
    await part('ACP accounts', () => {
      if (acpAccounts.apply(held.acp ?? [])) d.onAcpChange();
    });
    // Before the settings, whose folder accounts pin chats again.
    await part('migrations', () =>
      runHostMigrations(hostStateStore, { daemon: d.daemon(), secrets: held }),
    );
    await part('settings', () => applySharedHostSettings(snapshot.settings));
    if (!cleanupRan) {
      cleanupRan = true;
      await part('startup cleanup', () => runStartupCleanup(snapshot.settings));
    }
    claudeAccounts.noteHeldElsewhere(snapshot.claudeHeldElsewhere);
    const applyAccounts = <K extends ProviderAccountsKey>(key: K): void | Promise<void> =>
      sharedAccountStores[key](held[key]);
    for (const provider of ACCOUNT_PROVIDERS) {
      await part(`${provider.label} accounts`, () => applyAccounts(provider.accountsKey));
    }
    await part('Claude Code settings', () => {
      // Before the overlay, so a run starting meanwhile still has it from one of the two.
      d.claudeAccountEnv.set(
        held.claudeEnv?.rev,
        async () =>
          (await d.broker.get('claudeEnv', 'claudeEnv', { purpose: 'claude settings env' })).value,
      );
      const before = hostStateStore.get().claudeSettingsManagedKeys ?? [];
      const managed = overlayClaudeSettings(
        d.claudeHome,
        snapshot.settings.claudeSettingsJson,
        before,
      );
      if (managed.join('\0') !== before.join('\0')) {
        hostStateStore.update({ claudeSettingsManagedKeys: managed });
      }
    });
    await part('provider settings', () => applyProviderOwnSettings(snapshot.settings));
    d.send(claudeAccounts.buildReport());
    d.publish();
    if (d.noteSnapshotApplied()) {
      // The first account and key sync is in: only now is a missing credential
      // or an unreadable catalogue a real fault rather than a host still starting.
      const result = await claudeAccounts.checkLogin();
      if (!result.ok) {
        logger.error(
          { err: result.reason },
          'patch-daemon: Claude OAuth not ready after the first account sync',
        );
      }
      warmModelCatalog('first sync');
    }
    logger.info({ version: snapshot.version, errors }, 'shared settings: snapshot applied');
    if (!voiceGapsLogged) {
      voiceGapsLogged = true;
      voice.logGaps();
    }
    return errors.length ? errors.join('; ') : undefined;
  };

  return { applySnapshot, warmModelCatalog };
}
