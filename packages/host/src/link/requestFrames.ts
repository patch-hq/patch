import { AcpRegistry } from '../acpRegistry.js';
import { CodexAccounts } from '../codexAccounts.js';
import { ModelEndpointRegistry } from '../modelEndpoints.js';
import { Daemon } from '../chatRunner.js';
import { type SdkBackend } from '../sdkBackend.js';
import { checkAwsProfile } from '../bedrockAccounts.js';
import { ClaudeAccounts } from '../accounts/claudeAccounts.js';
import { createAccountService } from '../accounts/accountService.js';
import { rows } from './router.js';
import { handleHostWake } from '../hostWake.js';
import { handleHookCheck } from '../hookCheck.js';
import { FolderRegistry } from '../folders.js';
import { ModelCatalog } from '../modelCatalog.js';
import { handleBackgroundTaskStatsRequest } from '../backgroundTaskStats.js';
import { StrayProcessTracker, handleStrayProcessesRequest } from '../strayProcesses.js';
import {
  handleWatchCheckInRequest,
  handleWatchOutputRequest,
  handleWatchListRequest,
  handleWatchStopRequest,
} from '../watchRequests.js';
import { handleDelegateControlRequest } from '../delegateControlRequests.js';
import { createAiJobs } from '../aiJobs.js';
import { handleHostFilesRequest } from '../hostFiles.js';
import { McpApps } from '../mcpApps.js';
import { handleBlobRequest } from '../blobFetch.js';
import { ChatTokenReader, UsageHistoryStore } from '../usageHistory.js';
import { type SecretsStore } from '../secrets.js';
import {
  handleSkillsRequest,
  handleModelsRequest,
  handleRecurrenceTranslateRequest,
  handleLinkSummaryRequest,
  handleFoldersBrowseRequest,
  answerFoldersCheck,
  answerChatAdopt,
  handleChatMoveRequest,
} from './surfaceRequests.js';
import {
  handleAttachmentStore,
  handleAttachmentDelete,
  handleSecretsMutation,
  handleFilesRequest,
  handleFileOpRequest,
  handleDocRequest,
  handleDocActionRequest,
  handleDocConvertRequest,
  handleDocExportRequest,
} from './files.js';

import type { Logger } from 'pino';
import type { HostInfoEvent } from '@patch/wire';
import type { FrameTables } from './router.js';

// The requests a surface makes of this host that it answers from its own state: files and
// documents, attachments and secrets, watches and processes, models and skills, folders and
// chat moves, usage, and the agent browser.

export interface RequestFramesDeps {
  hostId: string;
  patchHome: string;
  logger: Logger;
  daemon: Daemon;
  strayProcesses: StrayProcessTracker;
  watchDeps: Parameters<typeof handleWatchListRequest>[1];
  modelCatalog: ModelCatalog;
  codexAccounts: CodexAccounts;
  modelEndpoints: ModelEndpointRegistry;
  acpRegistry: AcpRegistry;
  claudeAccounts: ClaudeAccounts;
  accountService: Pick<ReturnType<typeof createAccountService>, 'resolveCredential'>;
  aiJobs: Pick<ReturnType<typeof createAiJobs>, 'translateRecurrenceRule' | 'summariseLink'>;
  folderRegistry: FolderRegistry;
  mcpApps: McpApps;
  secretsStore: SecretsStore;
  usageHistory: UsageHistoryStore;
  chatTokens: ChatTokenReader;
  routedBackend: SdkBackend;
  describeHost: () => HostInfoEvent;
}

export function createRequestFrames(d: RequestFramesDeps): FrameTables {
  const { logger, daemon, strayProcesses, watchDeps, modelCatalog, codexAccounts, modelEndpoints } =
    d;
  const { acpRegistry, claudeAccounts, accountService, aiJobs, folderRegistry, mcpApps } = d;
  const { secretsStore, usageHistory, chatTokens, routedBackend, describeHost, patchHome } = d;
  const selfHostId = d.hostId;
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
      'patch.stray_processes.request': (event, sender) =>
        handleStrayProcessesRequest(
          event,
          strayProcesses,
          (chatId) => daemon.chatState.get(chatId) !== undefined,
          sender,
          logger,
        ),
      'patch.watch_list.request': (event, sender) =>
        handleWatchListRequest(event, watchDeps, sender, logger),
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
            stop: (parent, id) => daemon.delegates.stop(parent, id),
            spinOff: (parent, id) => daemon.delegates.spinOff(parent, id),
          },
          sender,
          logger,
        ),
      'patch.watch_stop.request': (event, sender) =>
        handleWatchStopRequest(event, watchDeps, sender, logger),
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
      ...rows(['patch.secrets.set_request', 'patch.secrets.delete_request'], (event, sender) =>
        handleSecretsMutation(event, secretsStore, sender, logger),
      ),
      'patch.browser_use.request': async (event, sender) => {
        // Reports whether the agent browser is driving this host, or on 'stop' closes it.
        const { requestId, action } = event;
        void (async () => {
          const closed = action === 'stop' ? await daemon.browser.manager.stop() : undefined;
          const st = daemon.browser.manager.status();
          sender({
            type: 'patch.browser_use.response',
            requestId,
            active: st.active,
            ...(st.action ? { actionLabel: st.action } : {}),
            ...(st.since !== undefined ? { since: st.since } : {}),
            tabs: st.tabs,
            ...(st.lastStoppedAt !== undefined ? { lastStoppedAt: st.lastStoppedAt } : {}),
            ...(closed !== undefined ? { closed } : {}),
          });
        })().catch((err: unknown) => {
          logger.error({ err, requestId }, 'browser_use request failed');
        });
      },
      'patch.usage.read.request': (event, sender) =>
        sender({
          type: 'patch.usage.read.response',
          requestId: event.requestId,
          hostId: selfHostId,
          samples: usageHistory.read(event.since, event.until),
          chats: chatTokens.read(event.since, event.until),
        }),
    },
    hostScoped: {
      'patch.folders_check.request': (event, sender) =>
        sender(answerFoldersCheck(event, selfHostId)),
      'patch.chat_adopt.request': (event, sender) =>
        sender(answerChatAdopt(event, daemon, logger, selfHostId)),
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
