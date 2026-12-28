import { encode, WIRE_PROTOCOL_VERSION, type ServerMoveRecord, type WireEvent } from '@patch/wire';
import type WebSocket from 'ws';
import type { ComposerDraftStore } from '../composer-drafts.js';
import type { DraftAttachmentStore } from '../draft-attachments.js';
import type { HostLink } from '../host-link.js';
import type { NewChatDraftStore } from '../new-chat-drafts.js';
import type { TaskStore } from '../tasks.js';
import type { ReportStore } from '../reports.js';
import type { ViewPositionStore } from '../view-position.js';
import type { ListViewStore } from '../list-view.js';
import type { HostPresence } from './host-presence.js';
import type { HostReports } from './host-reports.js';
import type { CallRelay } from './call-relay.js';

export interface GreetingDeps {
  hostLink: Pick<HostLink, 'isOnline'>;
  reports: Pick<HostReports, 'roster' | 'registeredHostIds' | 'foldersOf'>;
  hostPresence: Pick<HostPresence, 'offlineEvent'>;
  calls: Pick<CallRelay, 'snapshot'>;
  composerDrafts?: Pick<ComposerDraftStore, 'list'>;
  composerAttachments?: Pick<DraftAttachmentStore, 'list'>;
  viewPosition?: Pick<ViewPositionStore, 'get'>;
  listView?: Pick<ListViewStore, 'get'>;
  newChatDrafts?: Pick<NewChatDraftStore, 'list'>;
  tasks?: Pick<TaskStore, 'state'>;
  agentReports?: Pick<ReportStore, 'state'>;
  newChatAttachments?: Pick<DraftAttachmentStore, 'list'>;
  /** The chat record is held, so a surface follows chats on the account feed. */
  accountFeed: boolean;
  /** Content hash of the served web bundle, so a surface live-reloads after a deploy (spec/14 § Live updates). */
  getAppVersion?: () => string | undefined;
  serverVersion?: string;
  sharedSettings?: () => WireEvent;
  timersSnapshot?: () => WireEvent;
  cardsSnapshot?: () => WireEvent;
  serverMove?: () => ServerMoveRecord | null;
}

/**
 * Everything a surface is told the moment it authenticates, so it renders
 * current from the greeting alone, even when every host is asleep.
 */
export function sendGreeting(
  deps: GreetingDeps,
  socket: WebSocket,
  accountId: string,
  surfaceId: string,
): void {
  const send = (event: WireEvent): void => socket.send(encode(event));
  const webBundleHash = deps.getAppVersion?.();
  const serverMove = deps.serverMove?.();
  send({
    type: 'auth.ok',
    accountId,
    surfaceId,
    hosts: deps.reports.roster(),
    ...(webBundleHash ? { webBundleHash } : {}),
    ...(deps.accountFeed ? { accountFeed: true as const } : {}),
    changes: true as const,
    draftEditTimes: true as const,
    // So a surface that meets a frame it cannot read can tell which side is behind.
    protocol: WIRE_PROTOCOL_VERSION,
    ...(deps.serverVersion ? { serverVersion: deps.serverVersion } : {}),
    ...(serverMove ? { serverMove } : {}),
  });

  const drafts = deps.composerDrafts?.list() ?? [];
  if (drafts.length > 0) send({ type: 'composer_draft.list', drafts });
  // The attachment and new-chat lists are sent even when empty, so a surface drops
  // what was removed elsewhere while it was away.
  if (deps.composerAttachments) {
    send({
      type: 'composer_draft.attachments_list',
      drafts: deps.composerAttachments.list().map((e) => ({
        chatId: e.key,
        attachments: e.attachments,
        updatedAt: e.updatedAt,
      })),
    });
  }
  const viewPosition = deps.viewPosition?.get();
  if (viewPosition) send({ type: 'view_position.updated', ...viewPosition });
  if (deps.listView) send({ type: 'list_view.updated', ...deps.listView.get() });
  if (deps.newChatDrafts) send({ type: 'new_chat_draft.list', drafts: deps.newChatDrafts.list() });
  if (deps.tasks) send(deps.tasks.state());
  if (deps.agentReports) send(deps.agentReports.state());
  if (deps.newChatAttachments) {
    send({
      type: 'new_chat_draft.attachments_list',
      drafts: deps.newChatAttachments.list().map((e) => ({
        id: e.key,
        attachments: e.attachments,
        updatedAt: e.updatedAt,
      })),
    });
  }

  // Every registered host is named, including ones that never connected: an asleep
  // host will never send the `host.online` the Hosts list would wait for.
  for (const hostId of deps.reports.registeredHostIds()) {
    send(
      deps.hostLink.isOnline(hostId)
        ? { type: 'host.online', hostId }
        : deps.hostPresence.offlineEvent(hostId),
    );
    // A host emits these only on its own link auth, so a later surface is replayed the cache.
    const folders = deps.reports.foldersOf(hostId);
    if (folders) send(folders);
  }
  send(deps.calls.snapshot());
  const shared = deps.sharedSettings?.();
  if (shared) send(shared);
  const timersNow = deps.timersSnapshot?.();
  if (timersNow) send(timersNow);
  const cardsNow = deps.cardsSnapshot?.();
  if (cardsNow) send(cardsNow);
}
