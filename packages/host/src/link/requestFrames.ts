import { AcpRegistry } from '../acpRegistry.js';
import { CodexAccounts } from '../codexAccounts.js';
import { ModelEndpointRegistry } from '../modelEndpoints.js';
import { Daemon } from '../chatRunner.js';
import { type SdkBackend } from '../sdkBackend.js';
import { checkAwsProfile } from '../bedrockAccounts.js';
import { ClaudeAccounts } from '../accounts/claudeAccounts.js';
import type { AccountService } from '../providerAdapters.js';
import { handleHostWake } from '../hostWake.js';
import { handleHookCheck } from '../hookCheck.js';
import { FolderRegistry } from '../folders.js';
import { ModelCatalog } from '../modelCatalog.js';
import { handleBackgroundTaskStatsRequest } from '../backgroundTaskStats.js';
import {
  handleWatchCheckInRequest,
  handleWatchOutputRequest,
  type WatchRequestsDeps,
} from '../watchRequests.js';
import { handleDelegateControlRequest } from '../delegateControlRequests.js';
import { createAiJobs } from '../aiJobs.js';
import { handleHostFilesRequest } from '../hostFiles.js';
import { McpApps } from '../mcpApps.js';
import { handleBlobRequest } from '../blobFetch.js';
import {
  handleSkillsRequest,
  handleModelsRequest,
  handleRecurrenceTranslateRequest,
  handleLinkSummaryRequest,
  handleGoalDraftRequest,
  handleFoldersBrowseRequest,
  handleChatMoveRequest,
} from './surfaceRequests.js';
import {
  handleAttachmentStore,
  handleAttachmentDelete,
  handleFilesRequest,
  handleFileOpRequest,
  handleDocRequest,
  handleDocActionRequest,
  handleDocConvertRequest,
  handleDocExportRequest,
} from './files.js';

import type { Logger } from 'pino';
import type { HostInfoEvent, PatchBrowserUseResponseEvent } from '@patch/wire';
import type { FrameTables } from './router.js';

// The requests a surface makes of this host that it answers from its own state: files and
// documents and attachments, watches and processes, models and skills, folders and
// chat moves, usage, and the agent browser.

export interface RequestFramesDeps {
  hostId: string;
  patchHome: string;
  logger: Logger;
  daemon: Daemon;
  watchDeps: WatchRequestsDeps;
  modelCatalog: ModelCatalog;
  codexAccounts: CodexAccounts;
  modelEndpoints: ModelEndpointRegistry;
  acpRegistry: AcpRegistry;
  claudeAccounts: ClaudeAccounts;
  accountService: Pick<AccountService, 'resolveCredential'>;
  aiJobs: Pick<ReturnType<typeof createAiJobs>, 'translateRecurrenceRule' | 'summariseLink'>;
  folderRegistry: FolderRegistry;
  mcpApps: McpApps;
  routedBackend: SdkBackend;
  describeHost: () => HostInfoEvent;
}

export function createRequestFrames(d: RequestFramesDeps): FrameTables {
  const { logger, daemon, watchDeps, modelCatalog, codexAccounts, modelEndpoints } = d;
  const { acpRegistry, claudeAccounts, accountService, aiJobs, folderRegistry, mcpApps } = d;
  const { routedBackend, describeHost, patchHome } = d;
  const selfHostId = d.hostId;
  /** What Settings → Computer use shows for this host: the browser, Screen control and anything that failed. */
  const computerUseStatus = async (
    requestId: string,
    closed: number | undefined,
    failed?: string,
  ): Promise<PatchBrowserUseResponseEvent> => {
    let error = failed;
    const st = daemon.browser.manager.status();
    // A screen that cannot be checked is reported as an error by the server, never as idle.
    const screen = await daemon.screen.status().catch((err: unknown) => {
      logger.error({ err }, 'screen control status failed');
      error ??= `Screen control could not be checked: ${err instanceof Error ? err.message : String(err)}`;
      return undefined;
    });
    return {
      type: 'patch.browser_use.response',
      requestId,
      active: st.active,
      ...(st.action ? { actionLabel: st.action } : {}),
      ...(st.since !== undefined ? { since: st.since } : {}),
      tabs: st.tabs,
      ...(st.lastStoppedAt !== undefined ? { lastStoppedAt: st.lastStoppedAt } : {}),
      ...(closed !== undefined ? { closed } : {}),
      ...(screen ? { screen } : {}),
      ...(error !== undefined ? { error } : {}),
    };
  };
  return {
    open: {
      'patch.files.request': (event, sender) =>
        void handleFilesRequest(event, daemon, sender, logger),
      'patch.file_op.request': (event, sender) => handleFileOpRequest(event, daemon, sender),
      'patch.doc.request': (event, sender) => handleDocRequest(event, daemon, sender),
      'patch.doc_action.request': (event, sender) => handleDocActionRequest(event, daemon, sender),
      'patch.doc_convert.request': (event, sender) =>
        void handleDocConvertRequest(event, daemon, sender),
      'patch.doc_export.request': (event, sender) =>
        void handleDocExportRequest(event, daemon, sender),
      'patch.background_task_stats.request': (event, sender) =>
        void handleBackgroundTaskStatsRequest(
          event,
          (chatId) => daemon.chatState.get(chatId) !== undefined,
          sender,
          logger,
        ),
      'patch.watch_checkin.request': (event, sender) =>
        handleWatchCheckInRequest(event, watchDeps, sender, logger),
      'patch.watch_output.request': (event, sender) =>
        handleWatchOutputRequest(event, watchDeps, sender, logger),
      'patch.delegate_control.request': (event, sender) =>
        void handleDelegateControlRequest(
          event,
          {
            hasChat: (chatId) => daemon.chatState.get(chatId) !== undefined,
            isDelegateOf: (parent, id) => daemon.delegates.parentOf(id) === parent,
            pause: (parent, id) => daemon.delegates.pause(parent, id),
            resume: (parent, id) => daemon.delegates.resume(parent, id),
            spinOff: (parent, id) => daemon.delegates.spinOff(parent, id),
          },
          sender,
          logger,
        ),
      'patch.skills.request': (event, sender) => void handleSkillsRequest(event, sender, logger),
      'patch.backends.request': (event, sender) =>
        sender({
          type: 'patch.backends.response',
          requestId: event.requestId,
          hostId: selfHostId,
          backends: describeHost().backends as unknown as Record<string, unknown>[],
          accounts: claudeAccounts.buildReport().accounts as unknown as Record<string, unknown>[],
          ...(event.forSurfaceId ? { forSurfaceId: event.forSurfaceId } : {}),
        }),
      'patch.models.request': (event, sender) =>
        void handleModelsRequest(
          event,
          modelCatalog,
          sender,
          logger,
          selfHostId,
          codexAccounts,
          modelEndpoints,
          acpRegistry,
        ),
      'patch.recurrence.translate.request': (event, sender) =>
        void handleRecurrenceTranslateRequest(
          event,
          aiJobs.translateRecurrenceRule,
          sender,
          logger,
          selfHostId,
          patchHome,
        ),
      'patch.link_summary.request': (event, sender) =>
        void handleLinkSummaryRequest(
          event,
          aiJobs.summariseLink,
          sender,
          logger,
          selfHostId,
          patchHome,
        ),
      'patch.goal_draft.request': (event, sender) =>
        void handleGoalDraftRequest(event, daemon, sender, logger),
      'patch.folders.browse.request': (event, sender) =>
        void handleFoldersBrowseRequest(event, folderRegistry, sender, logger, selfHostId),
      'patch.chat_move.request': (event, sender) =>
        handleChatMoveRequest(event, daemon, sender, logger, selfHostId),
      'patch.host_files.request': (event, sender) =>
        void handleHostFilesRequest(event, sender, logger, selfHostId, {
          onWritten: (absPath) => daemon.files.noteHostFileWritten(absPath),
        }),
      'patch.mcp_app.request': (event, sender) => void mcpApps.handle(event, sender, selfHostId),
      'patch.blob.request': (event, sender) =>
        handleBlobRequest(event, daemon, sender, logger, selfHostId),
      'host.wake_request': (event, sender) => void handleHostWake(event, sender, logger),
      'hook.check_request': (event, sender) =>
        void handleHookCheck(event, sender, {
          sdkBackend: routedBackend,
          resolveOAuth: accountService.resolveCredential,
          logger,
        }),
      'patch.attachment.store_request': (event, sender) =>
        handleAttachmentStore(event, daemon, sender, logger),
      'patch.attachment.delete_request': (event, sender) =>
        handleAttachmentDelete(event, daemon, sender, logger),
      'patch.browser_use.request': (event, sender) => {
        // Reports whether the agent browser or Screen control is driving this host; 'stop' stops both.
        const { requestId, action } = event;
        void (async () => {
          if (action === 'stop') daemon.screen.stop();
          const closed = action === 'stop' ? await daemon.browser.manager.stop() : undefined;
          sender(await computerUseStatus(requestId, closed));
        })().catch((err: unknown) => {
          logger.error({ err, requestId }, 'browser_use request failed');
        });
      },
      'patch.screen_control.request': (event, sender) => {
        // Changes Screen control (spec/02 § Screen control); answered with the whole status.
        const { requestId, action } = event;
        void (async () => {
          let error: string | undefined;
          if (action === 'set-mode') {
            if (event.mode === undefined) error = 'set-mode needs a mode';
            else daemon.screen.setMode(event.mode);
          } else {
            await daemon.screen.openPermissionSettings().catch((err: unknown) => {
              error = err instanceof Error ? err.message : String(err);
            });
          }
          sender(await computerUseStatus(requestId, undefined, error));
        })().catch((err: unknown) => {
          logger.error({ err, requestId }, 'screen_control request failed');
        });
      },
    },
    hostScoped: {
      'patch.aws_profile_check.request': (event, sender) => {
        // Checks a Bedrock profile; only names and a yes/no go back, never a credential.
        void checkAwsProfile(event.awsProfile, {
          profiles: () => claudeAccounts.awsProfiles(),
        }).then(
          (result) => {
            sender({
              type: 'patch.aws_profile_check.response',
              requestId: event.requestId,
              hostId: selfHostId,
              ...result,
            });
          },
          (err: unknown) => {
            logger.error(
              { awsProfile: event.awsProfile, err: (err as Error).message },
              'AWS profile check failed',
            );
            sender({
              type: 'patch.aws_profile_check.response',
              requestId: event.requestId,
              hostId: selfHostId,
              exists: false,
              signedIn: null,
              error: `The check failed on this host: ${(err as Error).message}`,
            });
          },
        );
      },
    },
  };
}
