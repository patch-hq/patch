import { NOT_A_CHAT_ID, safeChatId } from '../../chat-id.js';
import type { RefuseAway } from '../../host-away-refusal.js';
import { type WireEvent } from '@patch/wire';
import { SCREEN_UNTRUSTED } from '@patch/wire/audio';
import type { Logger } from 'pino';
import type { ConnectedSurface, SurfaceConnections } from '../../areas/connections.js';
import { isPersonsApp, speaksForOwner } from '../../caller/caller.js';
import type { ActivityLog } from '../../activity-log.js';
import type { ChatState } from '../../chat-state.js';
import { noticeAllows } from '../../notifications/needs-you.js';
import { pendingRequests } from '../../pending-requests.js';
import type { RecordStore } from '../../record-store.js';
import type { ComposerDraftStore } from '../../composer-drafts.js';
import type { HostLink } from '../../host-link.js';
import type { PresenceTracker } from '../../presence.js';
import type { ServerQueue } from '../../server-queue.js';
import type { TaskStore } from '../../tasks.js';
import type { SensitiveAnswers } from '../../permissions/answers.js';
import type { VoiceAnswers } from '../../permissions/voice-answers.js';
import type { SurfaceCalls } from '../../voice/surface-calls.js';
import type { HostPresence } from '../host-presence.js';
import { applyTaskOp } from './stores.js';
import { rows, sendControlError, type FrameTable, type Verdict } from './table.js';

/** Requests about a live turn: sent now or not at all, and the sender is told which. */
const LIVE_CHAT_REQUESTS: ReadonlySet<string> = new Set([
  'chat.stop_request',
  'chat.continue_request',
  'chat.resume_now_request',
]);

export interface ChatFrameDeps {
  hostLink: Pick<HostLink, 'send' | 'hostId'>;
  chatState: Pick<ChatState, 'open' | 'held' | 'stateEventFor'>;
  refuseAway: RefuseAway;
  records: Pick<RecordStore, 'forkPoint' | 'openRequests'>;
  composerDrafts?: Pick<ComposerDraftStore, 'get' | 'clear'>;
  serverQueue?: Pick<
    ServerQueue,
    'enqueue' | 'ack' | 'dropMachine' | 'unqueue' | 'edit' | 'promote' | 'refuse' | 'passToHost'
  >;
  presence: Pick<PresenceTracker, 'setFocus'>;
  activity?: Pick<ActivityLog, 'recordFocus'>;
  connections: Pick<SurfaceConnections, 'sendToSurface'>;
  hostPresence: Pick<HostPresence, 'noteUnanswered'>;
  idGenerator: () => string;
  /** The shared voice devices and screens the owner has said trust everyone. */
  voiceTrustedDevices: () => readonly string[];
  /** Records the answer to a sensitive card before the host hears it (`permissions/answers.ts`). */
  sensitiveAnswers: SensitiveAnswers;
  /** What a voice-only app may answer, judged when the answer arrives (`permissions/voice-answers.ts`). */
  voiceAnswers: VoiceAnswers;
  surfaceCalls: Pick<SurfaceCalls, 'chatsHeldBy'>;
  tasks?: Pick<TaskStore, 'apply'>;
}

/** Everything a surface says about one chat that goes on to its host. */
export function chatFrames(deps: ChatFrameDeps): FrameTable {
  /** A message the handler does not accept is answered to the sender, naming it. */
  const refuseInput = (
    conn: ConnectedSurface,
    event: { chatId?: string; localId?: string },
    code: 'input_not_saved' | 'speaker_not_trusted' | 'forbidden',
    message: string,
  ): void => {
    if (event.chatId === undefined) return;
    deps.connections.sendToSurface(conn.surfaceId, {
      type: 'chat.error',
      chatId: event.chatId,
      error: { code, message },
      ...(event.localId !== undefined ? { rejectedLocalId: event.localId } : {}),
    });
  };

  const refuseUnsaved = (
    conn: ConnectedSurface,
    event: { type: string; chatId?: string; localId?: string },
    err: Error,
    log: Logger,
  ): void => {
    log.error(
      { chatId: event.chatId, type: event.type, err: err.message },
      'could not save a message for the host; refusing it',
    );
    refuseInput(
      conn,
      event,
      'input_not_saved',
      'The server could not save your message, so it was not sent. Try again.',
    );
  };

  /**
   * Send what a person said to the host that owns the chat, through its inbox
   * (spec/01 § Host inbox). It is on the server's disk before this returns true; when
   * that fails nothing was accepted and the sender is told so. False: not accepted.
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
  ): boolean => {
    try {
      return deps.hostLink.send(conn.surfaceId, event);
    } catch (err) {
      refuseUnsaved(conn, event, err as Error, log);
      return false;
    }
  };

  /**
   * A message held for this chat's host expired while no surface was connected to
   * be told (spec/12 § Host-offline UX): the surface that opens the chat is told now.
   */
  const tellHeldExpired = async (conn: ConnectedSurface, chatId: string): Promise<void> => {
    const status = (await deps.chatState.open(chatId))?.chatStatus;
    if (status?.state !== 'failed' || status.reason !== 'held_message_expired') return;
    const state = deps.chatState.stateEventFor(chatId);
    if (state) deps.connections.sendToSurface(conn.surfaceId, state);
    deps.connections.sendToSurface(conn.surfaceId, {
      type: 'chat.error',
      chatId,
      error: { code: 'held_message_expired', message: status.message ?? 'A held message expired.' },
    });
  };

  /** Hand a chat request to its host; a stop or change that did not reach it is said to whoever pressed it. */
  const relayChatRequest = async (
    event: Extract<WireEvent, { type: ChatRequestType }>,
    conn: ConnectedSurface,
  ): Promise<Verdict | void> => {
    if ('chatId' in event && typeof event.chatId === 'string') {
      conn.watchedChats.add(event.chatId);
      await deps.chatState.open(event.chatId);
    }
    const went = deps.hostLink.send(conn.surfaceId, event);
    // A change for a host that is not linked was not done, and the surface that made it keeps it for the host's return.
    const verdict = went ? undefined : 'later';
    if (!('chatId' in event) || typeof event.chatId !== 'string') return verdict;
    if (!LIVE_CHAT_REQUESTS.has(event.type)) return verdict;
    // Read without waiting (it was opened above): the host can answer, or go, the moment it has the frame.
    const host = deps.chatState.held(event.chatId)?.hostId ?? deps.hostLink.hostId();
    if (host === null) {
      deps.connections.sendToSurface(conn.surfaceId, {
        type: 'chat.error',
        chatId: event.chatId,
        error: { code: 'chat_not_found', message: `no such chat: ${event.chatId}` },
      });
      return verdict;
    }
    if (!went) {
      deps.connections.sendToSurface(conn.surfaceId, {
        type: 'chat.error',
        chatId: event.chatId,
        error: {
          code: 'daemon_unavailable',
          message: `${deps.refuseAway(host).message}, so that did not reach it. Try again when it is back.`,
        },
      });
      return verdict;
    }
    // Handed to a socket that may be dead: nothing answers a stop, so it is
    // remembered until the host speaks again, or is found to be away.
    deps.hostPresence.noteUnanswered(host, conn.surfaceId, event.chatId);
    return verdict;
  };

  return {
    'chat.focus_change': async (event, conn) => {
      deps.presence.setFocus(conn.accountId, conn.surfaceId, event.chatId);
      deps.activity?.recordFocus(conn.surfaceId, event.chatId);
      if (event.chatId === null) {
        // Drop what the device merely had open; what it follows on the account
        // feed keeps flowing to its copy.
        conn.watchedChats.clear();
        for (const chatId of conn.followedChats ?? []) conn.watchedChats.add(chatId);
      } else {
        conn.watchedChats.add(event.chatId);
      }
      // Stamped with the originating surface so the host can re-target that surface's open voice session.
      deps.hostLink.send(conn.surfaceId, { ...event, forSurfaceId: conn.surfaceId });
      if (event.chatId !== null) await tellHeldExpired(conn, event.chatId);
    },
    'chat.input': (event, conn, log) => {
      // A focus signal too: the surface clearly cares about this chat.
      conn.watchedChats.add(event.chatId);
      if (!speaksForOwner(conn, deps.voiceTrustedDevices())) {
        refuseInput(conn, event, 'speaker_not_trusted', SCREEN_UNTRUSTED);
        return;
      }
      // Heard by a screen's open microphone, not sent by a press (spec/16 § Who is speaking).
      const overheard = event.spoken === true && conn.surfaceKind === 'screen';
      // A card is answered by a person in their app: not by an app's words, nor by what a microphone heard.
      if (
        event.answers !== undefined &&
        (event.fromApp !== undefined || event.spoken === true || !isPersonsApp(conn))
      ) {
        refuseInput(conn, event, 'forbidden', 'Only a person can answer a card.');
        return;
      }
      // A message sent is a draft done, whichever surface sent it. Only while the
      // draft still is that message: a redelivery must not wipe what was typed since.
      const draft = deps.composerDrafts?.get(event.chatId);
      if (draft !== undefined && draft.text.trim() === event.message.trim()) {
        deps.composerDrafts?.clear(event.chatId);
      }
      // `source` is the voice-device hook's alone: a surface that set it could steer
      // the reply router to a voice device of its choosing. The same goes for what
      // only the host sets when it sends a turn back. `fromApp` is the one thing a
      // surface may state, since it only says the text is not the person's; the
      // record of it is built here.
      const {
        source: _spoofGuard,
        fromApp,
        spoken: _spoken,
        trigger: _trigger,
        fork: _fork,
        voicePrefix: _prefix,
        reveal: _reveal,
        drawnAtSeq: _drawn,
        ...sanitized
      } = event;
      void [_spoofGuard, _spoken, _trigger, _fork, _prefix, _reveal, _drawn];
      const sanitizedEvent: typeof event = fromApp
        ? { ...sanitized, source: { kind: 'mcp-app', ...fromApp } }
        : overheard
          ? {
              ...sanitized,
              source: {
                kind: 'voice-app',
                surfaceKind: 'web',
                speaker: { role: 'owner', by: 'trusted-device' },
              },
            }
          : sanitized;
      try {
        if (!deps.serverQueue?.enqueue(conn.surfaceId, sanitizedEvent)) {
          // Not accepted: sent as a change (a side thread's message), it stays with its sender.
          if (!relayToHost(conn, sanitizedEvent, log)) return 'later';
          deps.serverQueue?.ack(conn.surfaceId, sanitizedEvent);
        }
      } catch (err) {
        refuseUnsaved(conn, sanitizedEvent, err as Error, log);
        return 'later';
      }
      return undefined;
    },
    'chat.spawn_request': (event, conn) => {
      // The ChatId is allocated here and the host honours it.
      const chatId = event.chatId ?? deps.idGenerator();
      if (!safeChatId(chatId)) {
        sendControlError(conn, 'invalid_frame', NOT_A_CHAT_ID, chatId);
        return;
      }
      // The chat is filed under its task here; the host's schema does not know the field.
      // A task that has gone since the surface drew it is reported, and the chat still
      // starts (Unsorted) so what the user typed is not lost.
      // Who started a chat, and what it starts without, are said only by the server and the host.
      const {
        taskId,
        source: _source,
        parentChatId: _parent,
        nextSeq: _nextSeq,
        disabledTools: _tools,
        ...forHost
      } = event;
      if (taskId !== undefined)
        applyTaskOp(deps.tasks, conn, { kind: 'chat.assign', chatId, taskId });
      conn.watchedChats.add(chatId);
      deps.hostLink.send(conn.surfaceId, { ...forHost, chatId });
    },
    ...rows(['chat.fork_request', 'chat.side_request'], async (event, conn, log) => {
      // The fork point comes from the server's record of the chat, never the
      // host's log (spec/04 § Forking); one the surface sent is replaced.
      const { forkPoint: _sent, ...request } = event;
      void _sent;
      const row = await deps.chatState.open(event.chatId);
      const branchId = event.type === 'chat.side_request' ? event.branchId : undefined;
      const point = await deps.records.forkPoint(
        event.chatId,
        row ? { branches: row.branches, branchId: branchId ?? row.activeBranchId } : undefined,
        event.seq,
        event.type === 'chat.fork_request' ? 'edit' : 'side',
        row?.model,
      );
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
        });
        return;
      }
      // Held by the server's own queue while the host is away; only a request it could not write down is later.
      return relayToHost(conn, { ...request, forkPoint: point } as never, log)
        ? undefined
        : 'later';
    }),
    // `at` and `cause` are the host's echo of how a request ended: a surface cannot say it.
    'chat.permission_response': async (raw, conn, log) => {
      // A voice-only app is judged on the whole frame, before anything is taken off it.
      if (conn.surfaceKind === 'voice-app') {
        const verdict = deps.voiceAnswers(raw, conn.surfaceId);
        if (verdict !== null) {
          log.warn(
            {
              surfaceId: conn.surfaceId,
              chatId: raw.chatId,
              requestId: raw.requestId,
              decision: raw.decision,
              why: verdict.why,
            },
            'voice-only app refused: an answer it may not give',
          );
          sendControlError(conn, 'forbidden', verdict.refused, raw.chatId);
          return { refused: verdict.refused };
        }
      }
      const { notice, check, at: _at, cause: _cause, ...event } = raw;
      if (notice !== undefined && event.chatId !== undefined && event.decision !== 'deny') {
        const row = await deps.chatState.open(event.chatId);
        const requests = await pendingRequests(deps.records, event.chatId, row);
        if (!row || !noticeAllows(notice, event, row, requests)) {
          sendControlError(conn, 'forbidden', 'Open the chat to answer this.', event.chatId);
          return 'stale';
        }
      }
      const answered = await deps.sensitiveAnswers(
        { ...event, ...(check ? { check } : {}) },
        conn,
        notice !== undefined,
      );
      if (answered !== 'pass') {
        if (event.chatId !== undefined) {
          sendControlError(conn, 'forbidden', answered.refused, event.chatId);
        }
        return { refused: answered.refused };
      }
      return relayToHost(conn, event, log) ? undefined : 'later';
    },
    'chat.continue_request': async ({ turnId, ...event }, conn) => {
      const status = (await deps.chatState.open(event.chatId))?.chatStatus;
      // The failure the person saw is no longer the latest: there is nothing left to continue.
      if (turnId !== undefined && status?.lastEnd?.turnId !== turnId) return 'stale';
      // Only a chat the server reads as failed has anything to continue; the host decides from its own state.
      if (status?.state !== 'failed') return 'stale';
      return deps.hostLink.send(conn.surfaceId, event) ? undefined : 'later';
    },
    'chat.stop_request': async ({ turnId, ...event }, conn) => {
      // A Stop that names its turn ends that turn only: one held across a drop must not end a later turn.
      if (turnId !== undefined) {
        const status = (await deps.chatState.open(event.chatId))?.chatStatus;
        if (status?.turnId !== turnId) return 'stale';
      }
      // A person's Stop ends the turn they were watching; what an agent or the host
      // had queued behind it would start the moment it settles, and Stop would
      // look like it did nothing.
      deps.serverQueue?.dropMachine(event.chatId);
      return relayChatRequest(event, conn);
    },
    // Builds before the per-command cancel was removed still send it.
    'chat.tool_cancel_request': () => {},
    // Who sent a message is the server relay's to state, from a host's own connection.
    'patch.send_to': ({ source: _source, ...event }, conn) => relayChatRequest(event, conn),
    'patch.spawn': ({ source: _source, ...event }, conn) => relayChatRequest(event, conn),
    ...rows(CHAT_REQUEST_TYPES, relayChatRequest),
    // A voice-only app keeps a question open only on the chat of a call it holds.
    'chat.question_activity': (event, conn, log) => {
      if (
        conn.surfaceKind === 'voice-app' &&
        !deps.surfaceCalls.chatsHeldBy(conn.surfaceId).has(event.chatId)
      ) {
        log.warn(
          { surfaceId: conn.surfaceId, chatId: event.chatId },
          'voice-only app refused: question activity on a chat it holds no call on',
        );
        sendControlError(conn, 'forbidden', 'This call is not on that chat.', event.chatId);
        return { refused: 'This call is not on that chat.' };
      }
      return relayChatRequest(event, conn);
    },
  };
}

const CHAT_REQUEST_TYPES = [
  'chat.resume_now_request',
  'chat.branch_switch_request',
  'chat.branch_rename_request',
  'chat.send_back_request',
  'chat.resume_request',
  'chat.pin_request',
  'chat.question_activity',
  'meeting.control_request',
  'meeting.get_request',
  'meeting.audio_retry_request',
  'meeting.audio',
  'patch.browser_view.watch',
  'patch.browser_view.stop',
  'patch.browser_handoff.input',
  'patch.browser_handoff.control',
  'patch.browser_view.input',
  'patch.browser_view.drive',
  'patch.browser_view.open',
  'patch.screen_control.drive',
  'meeting.action_request',
  'meeting.notes_request',
  'meeting.my_notes_request',
  'meeting.writeup_request',
  'meeting.research_request',
  'chat.archive_request',
  'chat.snooze_request',
  'chat.snooze_back_clear_request',
  'chat.hide_request',
  'chat.settings',
  'chat.model_request',
  'chat.running_stop',
  'chat.handoff_recover_request',
  'chat.account_request',
  'chat.effort_request',
  'patch.peek.request',
  'ack',
] as const;

type ChatRequestType =
  | (typeof CHAT_REQUEST_TYPES)[number]
  | 'chat.stop_request'
  | 'patch.send_to'
  | 'patch.spawn';
