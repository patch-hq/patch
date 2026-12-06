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
import { setMcpOAuthCredentials } from './mcpClient.js';
import { ModelEndpointRegistry } from './modelEndpoints.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Daemon } from './chatRunner.js';
import type { WireEvent } from '@patch/wire';
import {
  type SettingsAdoptRequestEvent,
  type SettingsAdoptResponseEvent,
  type SettingsSnapshotEvent,
  type OwnSetting,
  PROVIDERS,
  type ProviderDescriptor,
  type HarnessId,
  acpSettingsId,
  type SharedSecrets,
  type ProviderAccountsKey,
  ACCOUNT_PROVIDERS,
  type SharedSettings,
  type SharedSettingsPatch,
} from '@patch/wire';
import { ClaudeAccounts } from './accounts/claudeAccounts.js';
import { ModelCatalog } from './modelCatalog.js';
import { HostStateStore } from './hostState.js';
import { createSharedSettingsApplier } from './sharedSettingsTable.js';
import { ProviderKeyStore } from './providerKeys.js';
import { TTS_VOICE_SETTING, TtsBackendId } from '@patch/wire';

// Applying the account's settings snapshot, and answering what the server asks this host to
// adopt: the host-side half of shared settings (sharedSettingsTable.ts holds the table).

export interface SnapshotHostDeps {
  hostId: string;
  logger: Logger;
  settings: HostSettings;
  hostStateStore: HostStateStore;
  providerKeys: ProviderKeyStore;
  acpAccounts: AcpAccounts;
  acpRegistry: AcpRegistry;
  claudeAccounts: ClaudeAccounts;
  codexAccounts: CodexAccounts;
  modelCatalog: ModelCatalog;
  modelEndpoints: ModelEndpointRegistry;
  providerAdapters: ProviderAdapters;
  webBotAuth: Parameters<typeof createSharedSettingsApplier>[0]['webBotAuth'];
  setDefaultModel: (model: string) => void;
  specialThreads: Pick<SpecialThreadsHost, 'applyModel' | 'applyManagerSettings'>;
  harness: Pick<Harness, 'apply'>;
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
  const selfHostId = d.hostId;
  let endpointKeys: Record<string, string> | undefined;
  let cleanupRan = false;
  let voiceGapsLogged = false;

  /**
   * Apply one `settings.snapshot`. Each part is applied on its own: a part that
   * cannot be applied is named in the returned error, and the rest still take
   * effect, so one refused key does not leave every other setting stale.
   */
  const warmModelCatalog = (when: string): void => {
    void modelCatalog.get().catch((err: unknown) => {
      logger.warn(
        { err: (err as Error).message },
        `model catalogue read failed on ${when}; pickers open empty until it succeeds`,
      );
    });
  };
  /**
   * Where each provider's shared accounts go on this host, keyed like the shared
   * settings' lists (`accountsKey`). Adding a provider with accounts is one entry.
   */
  const sharedAccountStores: {
    [K in ProviderAccountsKey]: (accounts: SharedSecrets[K]) => void | Promise<void>;
  } = {
    claude: (accounts) => claudeAccounts.applyShared(accounts),
    codex: (accounts) => codexAccounts.applyShared(accounts),
  };
  /**
   * spec/10 § Provider settings: write what the user chose for each provider's
   * own settings into its own files on this host, and each installed ACP
   * agent's into the file it declares. Nothing chosen, nothing written. Throws
   * naming every file that could not be written, after writing the rest.
   */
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
    applyManagerSettings: () => specialThreads.applyManagerSettings(),
    applyHarnessConfig: () => harness.apply(),
    applySpeechEngine: () => voice.speech()?.stt.repick(),
    logVoiceGaps: voice.logGaps,
  });
  // Once per host start, on the first settings snapshot (which carries the period).
  const runStartupCleanup = (cleanupPeriodDays: number): void => {
    if (cleanupPeriodDays === 0) {
      logger.info('startup cleanup off: cleanupPeriodDays is 0 (never)');
      return;
    }
    if (!Number.isInteger(cleanupPeriodDays) || cleanupPeriodDays < 1) {
      logger.error(
        { period: cleanupPeriodDays },
        'startup cleanup skipped: server sent no valid cleanupPeriodDays',
      );
      return;
    }
    void d
      .daemon()
      .cleanup.cleanupOldData(cutoffMs(Date.now(), cleanupPeriodDays))
      .then((r) =>
        logger.info(
          {
            chats: r.chats.length,
            worktrees: r.worktrees.removed.length,
            kept: r.worktrees.kept.length,
          },
          'startup cleanup done',
        ),
      )
      .catch((err) => logger.error({ err }, 'startup cleanup failed'));
  };
  const applySnapshot = async (snapshot: SettingsSnapshotEvent): Promise<string | undefined> => {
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
    // against the keys this snapshot carries, so they must already be held.
    await part('provider keys', () =>
      providerKeys.replaceAll(snapshot.secrets.providerKeys, snapshot.secrets.anthropicWorkspaceId),
    );
    // Before the settings, which apply the endpoints the keys belong to.
    await part('model endpoint keys', () => {
      endpointKeys = snapshot.secrets.endpointKeys;
    });
    await part('MCP sign-ins', () => {
      setMcpOAuthCredentials(snapshot.secrets.mcpOAuth ?? {});
    });
    await part('ACP accounts', () => {
      if (acpAccounts.apply(snapshot.secrets.acp ?? [])) d.onAcpChange();
    });
    await part('settings', () => applySharedHostSettings(snapshot.settings));
    if (!cleanupRan) {
      cleanupRan = true;
      await part('startup cleanup', () => runStartupCleanup(snapshot.settings.cleanupPeriodDays));
    }
    claudeAccounts.noteHeldElsewhere(snapshot.claudeHeldElsewhere);
    // Each provider with accounts takes its own list, through its entry in
    // `sharedAccountStores`; the loop names no provider.
    const applyAccounts = <K extends ProviderAccountsKey>(key: K): void | Promise<void> =>
      sharedAccountStores[key](snapshot.secrets[key]);
    for (const provider of ACCOUNT_PROVIDERS) {
      await part(`${provider.label} accounts`, () => applyAccounts(provider.accountsKey));
    }
    // After the accounts: a provider's own files include each account's. A file
    // that cannot be written is reported back in `settings.applied`.
    await part('provider settings', () => applyProviderOwnSettings(snapshot.settings));
    d.send(claudeAccounts.buildReport());
    d.publish();
    if (d.noteSnapshotApplied()) {
      // The accounts are known now: a park the restart carried over is released
      // where it may run, and its reset re-armed where it is still ahead
      // (spec/10 § Limits). Nothing else would wake it: no timer survived the
      // restart, and a usage reading may never come.
      d.daemon().parks.releaseRestored();
      // The first account and key sync is in: only now is a missing credential
      // or an unreadable catalogue a real fault rather than a host still starting.
      const result = await claudeAccounts.resolveOAuth();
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

  /**
   * Send a value this host holds up to the server (spec/01 § Settings —
   * values that start on a host). `import` is everything held before settings
   * were shared, asked once per host.
   */
  const answerAdopt = async (
    request: SettingsAdoptRequestEvent,
  ): Promise<SettingsAdoptResponseEvent> => {
    const base = {
      type: 'settings.adopt.response' as const,
      requestId: request.requestId,
      hostId: selfHostId,
    };
    try {
      switch (request.kind) {
        case 'import': {
          const state = hostStateStore.get();
          const imported: SharedSettingsPatch = {
            ...(state.permissionModeDefault
              ? { permissionModeDefault: state.permissionModeDefault }
              : {}),
            ...(state.ttsBackend ? { ttsBackend: state.ttsBackend } : {}),
            ...Object.fromEntries(
              TtsBackendId.options.flatMap((id) => {
                const v = state[TTS_VOICE_SETTING[id]];
                return v ? [[TTS_VOICE_SETTING[id], v]] : [];
              }),
            ),
            ...(state.elevenLabsModel ? { elevenLabsModel: state.elevenLabsModel } : {}),
            chatNameInterval: settings.chatNameInterval,
            autoJobs: settings.autoJobs,
            autoResumeRateLimit: settings.autoResumeRateLimit,
            limitBehaviour: settings.limitBehaviour,
            questionExpiry: settings.questionExpiry,
            questionExpirySeconds: settings.questionExpirySeconds,
            questionExpiredPrompt: settings.questionExpiredPrompt,
            harnessSystemPrompt: settings.harnessSystemPrompt ?? '',
            harnessToolsPrompt: settings.harnessToolsPrompt ?? null,
            harnessSkills: settings.harnessSkills ?? null,
            harnessMemoryEnabled: settings.harnessMemoryEnabled,
          };
          return {
            ...base,
            ok: true,
            result: {
              kind: 'import',
              import: {
                settings: imported,
                secrets: {
                  claude: claudeAccounts.exportAccounts(),
                  codex: codexAccounts.exportAll(),
                  providerKeys: {},
                },
              },
            },
          };
        }
        case 'claude-login':
          return {
            ...base,
            ok: true,
            result: {
              kind: 'claude-login',
              account: claudeAccounts.exportHostLogin(settings.hostName),
            },
          };
        case 'codex-login':
          return {
            ...base,
            ok: true,
            result: { kind: 'codex-login', account: await codexAccounts.exportHostLogin() },
          };
        case 'codex-signin':
          throw new Error('a ChatGPT sign-in is started with host.backend_add_account');
      }
    } catch (err) {
      logger.warn(
        { kind: request.kind, err: (err as Error).message },
        'shared settings: nothing to send up',
      );
      return { ...base, ok: false, error: (err as Error).message };
    }
  };

  return { applySnapshot, answerAdopt, warmModelCatalog };
}
