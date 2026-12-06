// The frames a surface sends to administer this host: rename, Manager handover, its MCP and
// tool settings, backend installs and accounts, components, folders, Claude memory, updates.

import type { HostInfoEvent, WireEvent } from '@patch/wire';
import { OUT_OF_BAND_SEQ } from '@patch/wire';
import type { Logger } from 'pino';
import { CODEX_BACKEND_ID, type CodexAccounts } from '../codexAccounts.js';
import type { ClaudeAccounts } from '../accounts/claudeAccounts.js';
import type { ClaudeProvision } from '../claudeProvision.js';
import {
  InvalidMemoryRefError,
  InvalidSettingsJsonError,
  MemoryNotFoundError,
} from '../claudeSettings.js';
import { ComponentNotOfferedError, type ComponentManager } from '../components.js';
import { expandHome } from '../expandHome.js';
import type { Harness } from '../harness.js';
import type { Daemon } from '../chatRunner.js';
import { CLAUDE_BACKEND_ID } from '../host.js';
import type { HostSettings } from '../hostSettings.js';
import type { HostStateStore } from '../hostState.js';
import { withBrowserToolsEnabled } from '../mcpServers.js';
import { applyUpdate, describeUpdateRefusal } from '../selfUpdate.js';
import type { SleepGuard } from '../sleepGuard.js';
import type { SpecialThreadsHost } from '../specialThreadsHost.js';
import { chatErrorFrame } from './chatCommands.js';
import { HostOpError, LINK_FOLDER_POLICY, refuseHostOp, type HostOps } from './hostOps.js';
import { type FrameTable, rows } from './router.js';
import type { SpecialThreadId } from '../specialThreads.js';

export interface HostAdminDeps {
  hostId: string;
  logger: Logger;
  settings: HostSettings;
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  describe: () => HostInfoEvent;
  daemon: () => Pick<Daemon, 'specialThread'>;
  specialThreads: Pick<SpecialThreadsHost, 'create' | 'announce'>;
  harness: Pick<Harness, 'apply' | 'refreshMcpTools' | 'ignoreClaudeMdOff'>;
  sleepGuard: Pick<SleepGuard, 'holdWhilePluggedIn' | 'releasePluggedInHold'>;
  codexAccounts: Pick<CodexAccounts, 'runtime' | 'add' | 'refresh' | 'report'>;
  claudeAccounts: Pick<ClaudeAccounts, 'refreshAndResume' | 'buildReport'>;
  claude: Pick<ClaudeProvision, 'installOnRequest'>;
  components: Pick<ComponentManager, 'install' | 'remove'>;
  hostOps: HostOps;
  stage: (version: string) => void;
  update: () => ReturnType<typeof applyUpdate>;
}

type BackendFrame =
  | 'host.backend_connect'
  | 'host.backend_disconnect'
  | 'host.backend_add_account'
  | 'host.backend_usage_refresh'
  | 'host.backend_reorder_accounts'
  | 'host.backend_install';

export function createHostAdmin(deps: HostAdminDeps): FrameTable {
  const { hostId, logger, settings, hostState, harness } = deps;
  const reply = (send: (e: WireEvent) => void): void => send(deps.describe());
  const invalid = (send: (e: WireEvent) => void, message: string): void =>
    send(chatErrorFrame('pending-spawn', 'invalid_frame', message));

  /** True, after telling the sender, when the frame names a backend this host does not have. */
  const refuseUnknownBackend = (
    frameType: BackendFrame,
    backendId: string,
    send: (e: WireEvent) => void,
  ): boolean => {
    const offered = deps.describe().backends.map((b) => b.id);
    if (offered.includes(backendId)) return false;
    const message = `${frameType}: this host has no backend with id: ${backendId} (has: ${offered.join(', ')})`;
    logger.warn({ backendId, offered }, message);
    send({
      type: 'chat.error',
      chatId: 'pending-spawn',
      error: { code: 'backend_not_found', message },
      seq: OUT_OF_BAND_SEQ,
    });
    return true;
  };

  const codexAccountAction = async (
    send: (e: WireEvent) => void,
    run: () => Promise<unknown>,
  ): Promise<void> => {
    try {
      await run();
    } catch (error) {
      send({
        ...deps.codexAccounts.report(),
        credentialError: { kind: 'rejected', message: (error as Error).message },
      });
    }
  };

  return {
    'host.rename': (event, send) => {
      settings.set({ hostName: event.hostName });
      logger.info({ hostName: settings.hostName }, 'host renamed');
      reply(send);
    },
    'host.manager_handover': (event) => {
      // Acted on once per change; the epoch names a change and is not compared.
      if (event.epoch === hostState.get().managerEpoch) {
        logger.info({ epoch: event.epoch }, 'manager: handover already acted on');
        return;
      }
      hostState.update({ managerEpoch: event.epoch });
      if (!settings.runsManager) settings.set({ runsManager: true });
      deps.specialThreads.create();
      deps.specialThreads.announce();
      // Every special thread continues from the server's high-water mark.
      const manager: SpecialThreadId = 'thread_manager';
      const nextSeqs = event.nextSeqs ?? { [manager]: event.nextSeq };
      const { specialThread } = deps.daemon();
      for (const [chatId, nextSeq] of Object.entries(nextSeqs)) {
        if (chatId !== manager) specialThread.continueFrom(chatId, nextSeq);
      }
      specialThread
        .handOver(manager, {
          nextSeq: nextSeqs[manager] ?? event.nextSeq,
          fromHostName: event.fromHostName,
          toHostName: event.toHostName,
          message: event.message,
          ...(event.folderReset !== undefined ? { folderReset: event.folderReset } : {}),
        })
        .catch((err: unknown) => logger.error({ err }, 'manager: handover failed'));
      logger.info({ epoch: event.epoch, nextSeqs }, 'manager: home moved here');
    },
    'host.settings': (event, send) => {
      // Only what stays with this host: its MCP servers and tool groups.
      if (event.harnessMcpServers !== undefined) {
        settings.set({ harnessMcpServers: event.harnessMcpServers });
        harness.apply();
        logger.info(
          {
            harnessMcpServers: settings.harnessMcpServers.map((s) => ({
              name: s.name,
              enabled: s.enabled,
              voice: s.voice,
              voiceOff: s.voiceOff.length,
            })),
          },
          'MCP server list changed',
        );
        void harness.refreshMcpTools();
      } else if (event.harnessBrowserToolsEnabled !== undefined) {
        // Legacy toggle: ignored when the frame carries the list.
        settings.set({
          harnessMcpServers: withBrowserToolsEnabled(
            settings.harnessMcpServers,
            event.harnessBrowserToolsEnabled,
          ),
        });
        harness.apply();
        logger.info(
          { harnessBrowserToolsEnabled: event.harnessBrowserToolsEnabled },
          'browser MCP servers toggled (legacy harnessBrowserToolsEnabled)',
        );
      }
      if (event.patchMcpEnabled !== undefined) {
        settings.set({ patchMcpEnabled: event.patchMcpEnabled });
        harness.apply();
        logger.info({ patchMcpEnabled: event.patchMcpEnabled }, 'patch MCP server toggled');
      }
      if (event.keepAwakeOnAc !== undefined) {
        settings.set({ keepAwakeOnAc: event.keepAwakeOnAc });
        if (event.keepAwakeOnAc) deps.sleepGuard.holdWhilePluggedIn();
        else deps.sleepGuard.releasePluggedInHold();
        logger.info({ keepAwakeOnAc: event.keepAwakeOnAc }, 'keep awake on AC toggled');
      }
      if (event.voiceToolGroupsOff !== undefined) {
        settings.set({ voiceToolGroupsOff: event.voiceToolGroupsOff });
        logger.info({ voiceToolGroupsOff: event.voiceToolGroupsOff }, 'voice tool groups changed');
      }
      if (event.agentToolGroupsOff !== undefined) {
        settings.set({ agentToolGroupsOff: event.agentToolGroupsOff });
        harness.apply();
        logger.info({ agentToolGroupsOff: event.agentToolGroupsOff }, 'agent tool groups changed');
      }
      if (event.refreshMcpTools === true) void harness.refreshMcpTools();
      if (event.harnessClaudeMdEnabled === false) harness.ignoreClaudeMdOff('host.settings');
      reply(send);
    },
    'host.backend_install': async (event, send) => {
      if (event.backendId === CODEX_BACKEND_ID) {
        // Failures are reported on the backend entry by the runtime itself.
        await deps.codexAccounts.runtime.ensure().catch((err: unknown) => {
          logger.error({ err }, 'codex-install: failed');
        });
      } else if (event.backendId === CLAUDE_BACKEND_ID) {
        await deps.claude.installOnRequest(event.reinstall === true);
      } else {
        refuseUnknownBackend(event.type, event.backendId, send);
      }
    },
    'host.backend_add_account': async (event, send) => {
      // Only a ChatGPT sign-in runs on a host. A Claude account is added through the server, which holds the accounts.
      if (event.backendId !== CODEX_BACKEND_ID) {
        const message = `host.backend_add_account: ${event.backendId} accounts are added in Settings → Credit sources, not on a host`;
        logger.warn({ backendId: event.backendId }, message);
        invalid(send, message);
        return;
      }
      await codexAccountAction(send, () => deps.codexAccounts.add(event));
    },
    'host.backend_usage_refresh': async (event, send) => {
      if (event.backendId === CODEX_BACKEND_ID) {
        await codexAccountAction(send, () => deps.codexAccounts.refresh());
        return;
      }
      if (refuseUnknownBackend(event.type, event.backendId, send)) return;
      // A person pressing Refresh asserts the situation changed, so a reading that
      // comes back spendable on a spent account is acted on at once.
      await deps.claudeAccounts.refreshAndResume();
      send(deps.claudeAccounts.buildReport());
    },
    ...rows(['host.component_install', 'host.component_remove'], (event, send) => {
      try {
        if (event.type === 'host.component_install') deps.components.install(event.componentId);
        else deps.components.remove(event.componentId);
      } catch (err) {
        if (!(err instanceof ComponentNotOfferedError)) throw err;
        logger.warn({ componentId: event.componentId }, err.message);
        send(chatErrorFrame('pending-spawn', 'component_not_offered', err.message));
      }
    }),
    'host.stage': (event) => deps.stage(event.version),
    'host.update': async (_event, send) => {
      // A successful apply restarts the process, so the frames below are reached only on refusal.
      const result = await deps.update();
      if (result.deferred) {
        // The button reads "Updating…" until the host reconnects.
        logger.info({ result: result.message }, 'host.update deferred');
        reply(send);
      } else if (!result.applied) {
        logger.warn({ reason: result.message }, 'host.update refused');
        invalid(send, describeUpdateRefusal(result.message));
      } else {
        logger.info({ result: result.message }, 'host.update applied');
        reply(send);
      }
    },
    ...rows(['host.folder_add', 'host.folder_remove'], (event, send) => {
      try {
        if (event.type === 'host.folder_add') {
          deps.hostOps.folders.add(event.path, send, LINK_FOLDER_POLICY);
        } else if (!deps.hostOps.folders.remove(event.path, send, LINK_FOLDER_POLICY)) {
          throw new HostOpError(
            'folder_invalid',
            `host.folder_remove: ${hostId} has no project root: ${expandHome(event.path)}`,
          );
        }
      } catch (err) {
        if (!(err instanceof HostOpError)) throw err;
        refuseHostOp(send, logger, event.type, err.code, err.message);
      }
    }),
    ...rows(['host.claude_memory_delete', 'host.claude_memory_set'], (event, send) => {
      try {
        if (event.type === 'host.claude_memory_set') {
          deps.hostOps.claude.setMemory(event.project, event.file, event.body, send);
        } else deps.hostOps.claude.deleteMemory(event.project, event.file, send);
      } catch (err) {
        if (!(err instanceof InvalidMemoryRefError || err instanceof MemoryNotFoundError))
          throw err;
        refuseHostOp(
          send,
          logger,
          event.type,
          'claude_settings_invalid',
          `${event.type}: ${hostId} — ${err.message}`,
        );
      }
    }),
    'host.claude_settings_set': (event, send) => {
      try {
        deps.hostOps.claude.setSettings(event.text, send);
      } catch (err) {
        if (!(err instanceof InvalidSettingsJsonError)) throw err;
        refuseHostOp(
          send,
          logger,
          event.type,
          'claude_settings_invalid',
          `${event.type}: ${hostId} — ${err.message}`,
        );
      }
    },
  };
}
