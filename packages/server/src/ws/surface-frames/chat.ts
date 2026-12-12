import { OUT_OF_BAND_SEQ, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ConnectedSurface, SurfaceConnections } from '../../areas/connections.js';
import type { ActivityLog } from '../../activity-log.js';
import type { ChatLogStore } from '../../chat-log-store.js';
import type { ChatRegistry } from '../../chat-registry.js';
import type { ComposerDraftStore } from '../../composer-drafts.js';
import type { HostLink } from '../../host-link.js';
import type { PresenceTracker } from '../../presence.js';
import type { ServerQueue } from '../../server-queue.js';
import type { ChatStateRelay } from '../chat-state.js';
import type { TaskStore } from '../../tasks.js';
import type { HostPresence } from '../host-presence.js';
import { applyTaskOp } from './stores.js';
import { rows, type FrameTable } from './table.js';

/** Requests about a live turn: sent now or not at all, and the sender is told which. */
const LIVE_CHAT_REQUESTS: ReadonlySet<string> = new Set([
  'chat.stop_request',
  'chat.continue_request',
  'chat.tool_cancel_request',
  'chat.resume_now_request',
]);

export interface ChatFrameDeps {
  hostLink: Pick<HostLink, 'send' | 'hostId'>;
  chatRegistry: Pick<ChatRegistry, 'get' | 'stateEventFor'>;
  chatLogStore?: Pick<ChatLogStore, 'forkPoint'>;
  composerDrafts?: Pick<ComposerDraftStore, 'get' | 'clear'>;
  onUserInput?: (chatId: string) => Promise<void>;
  serverQueue?: Pick<
    ServerQueue,
    'enqueue' | 'dropMachine' | 'unqueue' | 'edit' | 'promote' | 'refuse' | 'passToHost'
  >;
  presence: Pick<PresenceTracker, 'setFocus'>;
  activity?: Pick<ActivityLog, 'recordFocus'>;
  connections: Pick<SurfaceConnections, 'sendToSurface'>;
  hostPresence: Pick<HostPresence, 'noteUnanswered'>;
  chatState: Pick<ChatStateRelay, 'forwardContinue'>;
  idGenerator: () => string;
  tasks?: Pick<TaskStore, 'apply'>;
}

/** Everything a surface says about one chat that goes on to its host. */
export function chatFrames(deps: ChatFrameDeps): FrameTable {
  /**
   * Send what a person said to the host that owns the chat, through its inbox
   * (spec/01 § Host inbox). It is on the server's disk before this returns; when
   * that fails nothing was accepted and the sender is told so.
   */
  const relayToHost = (
    conn: ConnectedSurface,
    event: Extract<
      WireEvent,
      {
        type: 'chat.input' | 'chat.permission_response' | 'chat.fork_request' | 'chat.side_request';
      }
    >,
    log: Logger,
  ): void => {
    try {
      deps.hostLink.send(conn.surfaceId, event);
    } catch (err) {
      const chatId = event.chatId;
      log.error(
        { chatId, type: event.type, err: (err as Error).message },
        'could not save a message for the host; refusing it',
      );
      if (chatId === undefined) return;
      deps.connections.sendToSurface(conn.surfaceId, {
        type: 'chat.error',
        chatId,
        error: {
          code: 'input_not_saved',
          message: 'The server could not save your message, so it was not sent. Try again.',
        },
        seq: OUT_OF_BAND_SEQ,
        ...('localId' in event ? { rejectedLocalId: event.localId } : {}),
      });
    }
  };

  /**
   * A message held for this chat's host expired while no surface was connected to
   * be told (spec/12 § Host-offline UX): the surface that opens the chat is told now.
   */
  const tellHeldExpired = (conn: ConnectedSurface, chatId: string): void => {
    const status = deps.chatRegistry.get(chatId)?.chatStatus;
    if (status?.state !== 'failed' || status.reason !== 'held_message_expired') return;
    const state = deps.chatRegistry.stateEventFor(chatId);
    if (state) deps.connections.sendToSurface(conn.surfaceId, state);
    deps.connections.sendToSurface(conn.surfaceId, {
      type: 'chat.error',
      chatId,
      error: { code: 'held_message_expired', message: status.message ?? 'A held message expired.' },
      seq: OUT_OF_BAND_SEQ,
    });
  };

  /** Hand a chat request to its host; a stop or change that did not reach it is said to whoever pressed it. */
  const relayChatRequest = (
    event: Extract<WireEvent, { type: ChatRequestType }>,
    conn: ConnectedSurface,
  ): void => {
    if ('chatId' in event && typeof event.chatId === 'string') {
      conn.watchedChats.add(event.chatId);
    }
    const went = deps.hostLink.send(conn.surfaceId, event);
    if (!('chatId' in event) || typeof event.chatId !== 'string') return;
    if (!LIVE_CHAT_REQUESTS.has(event.type)) return;
    if (!went) {
      deps.connections.sendToSurface(conn.surfaceId, {
        type: 'chat.error',
        chatId: event.chatId,
        error: {
          code: 'daemon_unavailable',
          message:
            "This chat's host is offline, so that did not reach it. Try again when it is back.",
        },
        seq: OUT_OF_BAND_SEQ,
      });
      return;
    }
    // Handed to a socket that may be dead: nothing answers a stop, so it is
    // remembered until the host speaks again, or is found to be away.
    const host = deps.chatRegistry.get(event.chatId)?.hostId ?? deps.hostLink.hostId();
    if (host !== null) deps.hostPresence.noteUnanswered(host, conn.surfaceId, event.chatId);
  };

  return {
    'chat.focus_change': (event, conn) => {
      deps.presence.setFocus(conn.accountId, conn.surfaceId, event.chatId);
      deps.activity?.recordFocus(conn.surfaceId, event.chatId);
      if (event.chatId === null) {
        // Drop what the device merely had open; what it follows on the account
        // feed keeps flowing to its copy.
        conn.watchedChats.clear();
        for (const chatId of conn.followedChats ?? []) conn.watchedChats.add(chatId);
      } else {
        conn.watchedChats.add(event.chatId);
        tellHeldExpired(conn, event.chatId);
      }
      // Stamped with the originating surface so the host can re-target that surface's open voice session.
      deps.hostLink.send(conn.surfaceId, { ...event, forSurfaceId: conn.surfaceId });
    },
    'chat.input': (event, conn, log) => {
      // A focus signal too: the surface clearly cares about this chat.
      conn.watchedChats.add(event.chatId);
      // A message sent is a draft done, whichever surface sent it. Only while the
      // draft still is that message: a redelivery must not wipe what was typed since.
      const draft = deps.composerDrafts?.get(event.chatId);
      if (draft !== undefined && draft.text.trim() === event.message.trim()) {
        deps.composerDrafts?.clear(event.chatId);
      }
      // `source` is the voice-device hook's alone: a surface that set it could steer
      // the reply router to a voice device of its choosing. The same goes for what
      // only the host sets when it sends a turn back.
      const {
        source: _spoofGuard,
        trigger: _trigger,
        fork: _fork,
        voicePrefix: _prefix,
        reveal: _reveal,
        drawnAtSeq: _drawn,
        ...sanitized
      } = event;
      void [_spoofGuard, _trigger, _fork, _prefix, _reveal, _drawn];
      const sanitizedEvent = sanitized as typeof event;
      if (!deps.serverQueue?.enqueue(conn.surfaceId, sanitizedEvent)) {
        relayToHost(conn, sanitizedEvent, log);
      }
      void deps.onUserInput?.(event.chatId);
    },
    'chat.spawn_request': (event, conn) => {
      // The ChatId is allocated here and the host honours it.
      const chatId = event.chatId ?? deps.idGenerator();
      // The chat is filed under its task here; the host's schema does not know the field.
      // A task that has gone since the surface drew it is reported, and the chat still
      // starts (Unsorted) so what the user typed is not lost.
      const { taskId, ...forHost } = event;
      if (taskId !== undefined)
        applyTaskOp(deps.tasks, conn, { kind: 'chat.assign', chatId, taskId });
      conn.watchedChats.add(chatId);
      deps.hostLink.send(conn.surfaceId, { ...forHost, chatId });
    },
    ...rows(['chat.fork_request', 'chat.side_request'], (event, conn, log) => {
      // The fork point comes from the server's record of the chat, never the
      // host's log (spec/04 § Forking); one the surface sent is replaced.
      const { forkPoint: _sent, ...request } = event;
      void _sent;
      const row = deps.chatRegistry.get(event.chatId);
      const branchId =
        event.type === 'chat.side_request'
          ? (event.branchId ?? row?.activeBranchId ?? undefined)
          : (row?.activeBranchId ?? undefined);
      const point =
        deps.chatLogStore?.forkPoint(
          event.chatId,
          branchId !== undefined ? { branches: row?.branches ?? [], branchId } : undefined,
          event.seq,
          event.type === 'chat.fork_request' ? 'edit' : 'side',
          row?.model,
        ) ?? null;
      if (point === null) {
        log.warn(
          { chatId: event.chatId, seq: event.seq, type: event.type },
          'fork refused: no fork point for this seq in the record',
        );
        deps.connections.sendToSurface(conn.surfaceId, {
          type: 'chat.error',
          chatId: event.chatId,
          error: {
            code: 'fork_point_not_found',
            message:
              event.type === 'chat.fork_request'
                ? `no user turn at seq ${event.seq} to fork from`
                : `no message at seq ${event.seq} to hang a side thread off`,
          },
          seq: OUT_OF_BAND_SEQ,
        });
        return;
      }
      relayToHost(conn, { ...request, forkPoint: point } as never, log);
    }),
    'chat.permission_response': (event, conn, log) => relayToHost(conn, event, log),
    'chat.continue_request': (event, conn) => {
      deps.chatState.forwardContinue(event.chatId, conn.surfaceId);
    },
    'chat.stop_request': (event, conn) => {
      // A person's Stop ends the turn they were watching; what an agent or the host
      // had queued behind it would start the moment it settles, and Stop would
      // look like it did nothing.
      deps.serverQueue?.dropMachine(event.chatId);
      relayChatRequest(event, conn);
    },
    ...rows(CHAT_REQUEST_TYPES, relayChatRequest),
  };
}

const CHAT_REQUEST_TYPES = [
  'chat.tool_cancel_request',
  'chat.resume_now_request',
  'chat.branch_switch_request',
  'chat.branch_rename_request',
  'chat.send_back_request',
  'chat.resume_request',
  'chat.pin_request',
  'chat.question_activity',
  'meeting.control_request',
  'meeting.get_request',
  'meeting.audio',
  'patch.browser_view.watch',
  'patch.browser_view.stop',
  'patch.browser_handoff.input',
  'patch.browser_handoff.control',
  'patch.browser_view.input',
  'patch.browser_view.drive',
  'patch.browser_view.open',
  'meeting.action_request',
  'meeting.notes_request',
  'meeting.my_notes_request',
  'meeting.writeup_request',
  'meeting.research_request',
  'chat.archive_request',
  'chat.snooze_request',
  'chat.snooze_back_clear_request',
  'chat.ask_done_request',
  'chat.hide_request',
  'file.write',
  'chat.settings',
  'chat.model_request',
  'chat.running_stop',
  'chat.handoff_recover_request',
  'chat.account_request',
  'patch.peek.request',
  'patch.send_to',
  'patch.spawn',
  'ack',
] as const;

type ChatRequestType = (typeof CHAT_REQUEST_TYPES)[number] | 'chat.stop_request';

/**
 * The server's queue holds every waiting message (spec/04 § Message queueing) and
 * answers the controls for them itself. One it no longer holds has already been
 * handed to the host, which has no queue to ask.
 */
export function queueFrames(deps: Pick<ChatFrameDeps, 'serverQueue'>): FrameTable {
  const queue = deps.serverQueue;
  if (!queue) return {};
  return {
    'chat.unqueue_request': (event, conn) => {
      if (!queue.unqueue(event.chatId, event.localId) && !queue.passToHost(event, conn.surfaceId)) {
        queue.refuse('unqueue', event.chatId, event.localId, conn.surfaceId);
      }
    },
    'chat.edit_queued_request': (event, conn) => {
      if (
        !queue.edit(event.chatId, event.localId, event.message) &&
        !queue.passToHost(event, conn.surfaceId)
      ) {
        queue.refuse('edit', event.chatId, event.localId, conn.surfaceId);
      }
    },
    'chat.promote_request': (event, conn) => {
      if (
        !queue.promote(event.chatId, event.localId, conn.surfaceId) &&
        !queue.passToHost(event, conn.surfaceId)
      ) {
        queue.refuse('promote', event.chatId, event.localId, conn.surfaceId);
      }
    },
  };
}
