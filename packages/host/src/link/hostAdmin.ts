// Frames a surface sends to administer this host: rename, settings, installs, accounts, components, folders, updates.

import type { FolderTrust } from '../folderTrust.js';
import type { HostInfoEvent, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { CODEX_BACKEND_ID, type CodexAccounts } from '../codexAccounts.js';
import type { ClaudeAccounts } from '../accounts/claudeAccounts.js';
import type { ClaudeProvision } from '../claudeProvision.js';
import { ComponentNotOfferedError, type ComponentManager } from '../components.js';
import { expandHome } from '../expandHome.js';
import type { Harness } from '../harness.js';
import { CLAUDE_BACKEND_ID } from '../host.js';
import type { HostSettings } from '../hostSettings.js';
import { describeUpdateRefusal } from '../update/project.js';
import type { UpdateService } from '../update/service.js';
import type { SleepGuard } from '../sleepGuard.js';
import { chatErrorFrame } from './chatCommands.js';
import { HostOpError, LINK_FOLDER_POLICY, refuseHostOp, type HostOps } from './hostOps.js';
import { type FrameTable, rows } from './router.js';

export interface HostAdminDeps {
  hostId: string;
  logger: Logger;
  settings: HostSettings;
  describe: () => HostInfoEvent;
  harness: Pick<Harness, 'refreshMcpTools'> & { claudeMcp: Pick<Harness['claudeMcp'], 'setOn'> };
  sleepGuard: Pick<SleepGuard, 'holdWhilePluggedIn' | 'releasePluggedInHold'>;
  codexAccounts: Pick<CodexAccounts, 'runtime' | 'add' | 'refresh' | 'report'>;
  claudeAccounts: Pick<ClaudeAccounts, 'refreshAndOfferContinue' | 'buildReport'>;
  claude: Pick<ClaudeProvision, 'installOnRequest'>;
  components: Pick<ComponentManager, 'install' | 'remove'>;
  hostOps: HostOps;
  selfUpdate: Pick<UpdateService, 'stage' | 'update'>;
  folderTrust: Pick<FolderTrust, 'trust' | 'untrust'>;
}

type BackendFrame =
  | 'host.backend_connect'
  | 'host.backend_disconnect'
  | 'host.backend_add_account'
  | 'host.backend_usage_refresh'
  | 'host.backend_reorder_accounts'
  | 'host.backend_install';

export function createHostAdmin(deps: HostAdminDeps): FrameTable {
  const { hostId, logger, settings, harness } = deps;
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
    'host.settings': (event, send) => {
      // Only what stays with this host.
      if (event.keepAwakeOnAc !== undefined) {
        settings.set({ keepAwakeOnAc: event.keepAwakeOnAc });
        if (event.keepAwakeOnAc) deps.sleepGuard.holdWhilePluggedIn();
        else deps.sleepGuard.releasePluggedInHold();
        logger.info({ keepAwakeOnAc: event.keepAwakeOnAc }, 'keep awake on AC toggled');
      }
      if (event.claudeMcpSet !== undefined) {
        harness.claudeMcp.setOn(event.claudeMcpSet.name, event.claudeMcpSet.on);
      }
      if (event.refreshMcpTools === true) void harness.refreshMcpTools();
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
      await deps.claudeAccounts.refreshAndOfferContinue();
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
    'host.stage': (event) => deps.selfUpdate.stage(event.version),
    'host.update': async (_event, send) => {
      // A successful apply restarts the process, so the frames below are reached only on refusal.
      const result = await deps.selfUpdate.update();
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
    ...rows(['host.claude_mcp_save', 'host.claude_mcp_remove'], async (event, send) => {
      try {
        if (event.type === 'host.claude_mcp_save') {
          await deps.hostOps.claudeMcp.save(event.origin, event.name, event.server);
        } else await deps.hostOps.claudeMcp.remove(event.origin, event.name);
      } catch (err) {
        if (!(err instanceof HostOpError)) throw err;
        refuseHostOp(send, logger, event.type, err.code, err.message);
      }
    }),
    // Only a person on an app sends these; the server refuses them from an agent (spec/04 § Folder trust).
    ...rows(['host.trusted_folder_add', 'host.trusted_folder_remove'], (event, send) => {
      try {
        if (event.type === 'host.trusted_folder_add') deps.folderTrust.trust(event.path);
        else if (!deps.folderTrust.untrust(event.path)) {
          throw new HostOpError(
            'folder_invalid',
            `${event.type}: ${expandHome(event.path)} is not on the list of trusted folders on ${hostId}`,
          );
        }
      } catch (err) {
        if (err instanceof HostOpError)
          refuseHostOp(send, logger, event.type, err.code, err.message);
        else invalid(send, `${event.type}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),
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
  };
}
