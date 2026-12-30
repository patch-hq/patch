import { loadLinkSecret } from '../artifact-links.js';
import { createMediaLinks } from '../media-links.js';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import { registerAttachmentRoutes } from '../attachments.js';
import { ComposerDraftStore } from '../composer-drafts.js';
import { DraftAttachmentStore } from '../draft-attachments.js';
import { NewChatDraftStore } from '../new-chat-drafts.js';
import { TaskStore } from '../tasks.js';
import { ReportStore } from '../reports.js';
import { registerReportRoutes } from '../reports-routes.js';
import { registerAppItemRoutes } from '../app-items/routes.js';
import { AppItemStore } from '../app-items/store.js';
import { AppUpdates } from '../app-items/updates.js';
import { configuredPublicUrl } from '../public-url.js';
import { sendExpoData } from '../notifications/expo.js';
import { ViewPositionStore } from '../view-position.js';
import { ListViewStore } from '../list-view.js';
import { startHandoverPush } from '../view-position-push.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';

export interface DraftsArea {
  composerDrafts: ComposerDraftStore;
  viewPosition: ViewPositionStore;
  listView: ListViewStore;
  newChatDrafts: NewChatDraftStore;
  tasks: TaskStore;
  /** What agents handed the user with `patch_report` (spec/01 § Reports). */
  agentReports: ReportStore;
  /** Ties a connected app's item to a chat for a job (spec/08 § Action). */
  tieAppItem: (item: { app: string; id: string; title: string }, chatId: string) => void;
  composerAttachments: DraftAttachmentStore;
  newChatAttachments: DraftAttachmentStore;
  /** Serving copies of attached files. */
  attachmentsDir: string;
  /** Where the files of a new-chat draft wait. */
  newChatDraftAttachmentsDir: string;
}

/**
 * What the user has not finished or sent, kept on the server so any surface can
 * pick it up: composer and new-chat drafts, the files attached to them, and
 * where they were last looking and how their chat list is shown.
 */
export function buildDraftsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  settings: SharedSettingsService,
): DraftsArea {
  const { log, registry, accountDir, now, hostLink, idGenerator } = core;
  const store = { dataDir: accountDir, nowMs: now };

  const composerDrafts =
    opts.composerDrafts ??
    new ComposerDraftStore({ ...store, logger: log.child({ component: 'composer-drafts' }) });
  const viewPosition =
    opts.viewPosition ??
    new ViewPositionStore({ ...store, logger: log.child({ component: 'view-position' }) });
  const listView =
    opts.listView ??
    new ListViewStore({ dataDir: accountDir, logger: log.child({ component: 'list-view' }) });
  const newChatDrafts =
    opts.newChatDrafts ??
    new NewChatDraftStore({ ...store, logger: log.child({ component: 'new-chat-drafts' }) });
  const tasks =
    opts.tasks ?? new TaskStore({ ...store, logger: log.child({ component: 'tasks' }) });
  const agentReports =
    opts.agentReports ??
    new ReportStore({
      dir: process.env['PATCH_REPORTS_DIR'] ?? join(accountDir, 'reports'),
      nowMs: now,
      idGenerator,
      logger: log.child({ component: 'reports' }),
    });
  registerReportRoutes(app, {
    logger: log.child({ component: 'reports' }),
    registry,
    roster: core.store.roster,
    hostLink,
    store: agentReports,
  });
  const appLog = log.child({ component: 'app-items' });
  const appItems = new AppItemStore({ dir: accountDir, now, logger: appLog });
  const appUpdates = new AppUpdates({
    store: appItems,
    roster: core.store.roster,
    now,
    logger: appLog,
  });
  registerAppItemRoutes(app, {
    logger: appLog,
    registry,
    roster: core.store.roster,
    hostLink,
    store: appItems,
    updates: appUpdates,
    publicUrl: configuredPublicUrl,
    idGenerator,
    now,
  });
  app.addHook('onReady', async () => appUpdates.start());
  app.addHook('onClose', async () => appUpdates.stop());
  const composerAttachments =
    opts.composerAttachments ??
    new DraftAttachmentStore({
      ...store,
      fileName: 'composer-draft-attachments.json',
      logger: log.child({ component: 'composer-draft-attachments' }),
    });
  const newChatAttachments =
    opts.newChatAttachments ??
    new DraftAttachmentStore({
      ...store,
      fileName: 'new-chat-draft-attachments.json',
      logger: log.child({ component: 'new-chat-draft-attachments' }),
    });
  const attachmentsDir = process.env['PATCH_ATTACHMENTS_DIR'] ?? join(accountDir, 'attachments');
  // A new-chat draft has no chat to scope under yet, so its files wait here until `promote` moves them.
  const newChatDraftAttachmentsDir =
    process.env['PATCH_NEW_CHAT_DRAFT_ATTACHMENTS_DIR'] ??
    join(accountDir, 'new-chat-draft-attachments');
  registerAttachmentRoutes(app, {
    logger: log.child({ component: 'attachments' }),
    registry,
    roster: core.store.roster,
    hostLink,
    hostAsks: core.hostAsks,
    idGenerator,
    attachmentsDir,
    media: createMediaLinks(loadLinkSecret(core.secrets)),
    newChatDraftAttachmentsDir,
    composerAttachments,
    newChatAttachments,
  });

  // A real move wakes the phones with a silent push once it has held, so a phone that is put away is already there when opened.
  const stopHandoverPush = startHandoverPush({
    viewPosition,
    enabled: () => settings.current().syncPosition,
    phones: () => {
      const account = registry.getAccount();
      return account ? registry.listPushTokenRecords(account.accountId) : [];
    },
    sendData: opts.sendPushData ?? ((tokens, data) => sendExpoData(tokens, data)),
    logger: log.child({ component: 'view-position' }),
  });
  app.addHook('onClose', async () => stopHandoverPush());

  return {
    composerDrafts,
    viewPosition,
    listView,
    newChatDrafts,
    tasks,
    agentReports,
    tieAppItem: ({ app: name, id, title }, chatId) => {
      const item = appItems.tieFor(name, id, { chatId, title });
      appUpdates.changed(item.appId, item.id);
    },
    composerAttachments,
    newChatAttachments,
    attachmentsDir,
    newChatDraftAttachmentsDir,
  };
}
