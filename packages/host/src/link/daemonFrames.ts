import type { ChatErrorCode, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { ChatNotFoundError, FolderNotFoundError, NoModelCatalogueError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import type { MeetingManager } from '../meeting.js';
import type { RemoteHost } from './remoteHost.js';
import { chatInputToSendOptions } from '../sendOptions.js';
import { chatErrorFrame, chatFrames, createChatCommands, submitWithGoal } from './chatCommands.js';
import type { FrameTable, Sender } from './router.js';
import { handleSpawnRequest, type SpawnServices } from './spawnRequest.js';

/** A meeting needs speech-to-text and this host has none set up: the surface offers the two routes and the user picks. */
export class SpeechNotSetUpError extends Error {
  constructor() {
    super(
      'Meetings need speech-to-text and none is set up on this host. Add a speech API key in Settings → Connected services, or download the local voice models in Settings → Voice.',
    );
  }
}

export interface DaemonFrameServices extends SpawnServices {
  /** The server's read of a chat; a Manager delivery reads each finished chat's last reply through it. */
  peekFromServer: RemoteHost['peekFromServer'];
  meetings: MeetingManager;
  /** True once a speech route is set up on this host. */
  speechSetUp: () => boolean;
}

function meetingFrames({ meetings: m, speechSetUp }: DaemonFrameServices): FrameTable {
  return {
    'meeting.get_request': (e) => m.publish(e.chatId),
    'meeting.audio_retry_request': (e) => m.retryAudio(e.chatId),
    'meeting.control_request': async (e) => {
      switch (e.action) {
        case 'start':
          if (!speechSetUp()) throw new SpeechNotSetUpError();
          return m.start(e.chatId, e.settings, m.timeOf(e));
        case 'tune':
          if (!e.settings) throw new Error('meeting tune needs settings');
          return m.tune(e.chatId, e.settings);
        case 'name_voice':
          if (e.voice === undefined || e.name === undefined)
            throw new Error('meeting name_voice needs voice and name');
          return m.nameVoice(e.chatId, e.voice, e.name);
        case 'pause':
          return m.pause(e.chatId, m.timeOf(e));
        case 'resume':
          return m.resume(e.chatId, m.timeOf(e));
        case 'delete':
          return m.delete(e.chatId);
        default:
          return m.end(e.chatId, { held: e.held, at: m.timeOf(e), device: e.device });
      }
    },
    'meeting.audio': (e) => {
      const given = [e.capture, e.seq, e.capturedAt, e.sentAt].filter(
        (x) => x !== undefined,
      ).length;
      if (given !== 0 && given !== 4)
        throw new Error('meeting.audio needs all of capture, seq, capturedAt and sentAt, or none');
      return m.ingestAudio(
        e.chatId,
        e.source,
        Buffer.from(e.audioBase64, 'base64'),
        e.speakerName,
        e.device,
        e.capture !== undefined
          ? { capture: e.capture, seq: e.seq!, capturedAt: e.capturedAt!, sentAt: e.sentAt! }
          : undefined,
      );
    },
    'meeting.action_request': async (e) => {
      const given = [e.decision, e.owner, e.agentRuns, e.assign, e.title, e.add].filter(
        (x) => x !== undefined,
      ).length;
      if (given !== 1)
        throw new Error(
          'meeting.action_request needs exactly one of decision, owner, assign, title, add, agentRuns',
        );
      if (e.agentRuns !== undefined || e.add !== undefined) {
        if (e.actionId !== undefined)
          throw new Error('meeting.action_request agentRuns and add take no actionId');
        if (e.add !== undefined) m.addAction(e.chatId, e.add);
        else m.setAgentRunsActions(e.chatId, e.agentRuns === true);
        return;
      }
      if (e.actionId === undefined) throw new Error('meeting.action_request needs an actionId');
      if (e.owner !== undefined) m.setActionOwner(e.chatId, e.actionId, e.owner);
      else if (e.assign !== undefined) m.assignAction(e.chatId, e.actionId, e.assign);
      else if (e.title !== undefined) m.setActionTitle(e.chatId, e.actionId, e.title);
      else await m.decide(e.chatId, e.actionId, e.decision!);
    },
    'meeting.notes_request': (e) => m.editNotes(e.chatId, e.edit),
    'meeting.research_request': (e) => m.setResearch(e.chatId, e.on),
    'meeting.writeup_request': async (e) => {
      if ((e.writeup === undefined) === (e.regenerate === undefined))
        throw new Error('meeting.writeup_request needs exactly one of writeup, regenerate');
      if (e.writeup !== undefined) m.setWriteup(e.chatId, e.writeup);
      else await m.regenerateWriteup(e.chatId);
    },
    'meeting.my_notes_request': (e) => m.setMyNotes(e.chatId, e.text),
  };
}

/** The frames that act on the daemon's chats, each guarded so a failure answers on the wire. */
export function daemonFrames(services: DaemonFrameServices): FrameTable {
  const { daemon, logger } = services;
  const chats = createChatCommands(daemon, logger);
  const { browser } = daemon;
  const table: FrameTable = {
    ...Object.fromEntries(
      Object.entries(chatFrames).map(([type, row]) => [type, (e: never) => row(chats, e)]),
    ),
    ...meetingFrames(services),
    // Not a chat command: the control socket and agents' tools reach those, and only a person may trust.
    // A person took back a level one answer gave (spec/10 § Asking a person); only the server sends it.
    'chat.level_undo': (e) => daemon.permissions.levels.undo(e.chatId, e.requestId),
    'chat.trust_folder_request': (e, send) => {
      try {
        daemon.trustChatFolder(e.chatId);
      } catch (err) {
        logger.warn({ chatId: e.chatId, err: String(err) }, 'folder not trusted');
        send(chatErrorFrame(e.chatId, 'folder_trust_failed', (err as Error).message));
      }
    },
    'chat.untrust_folder_request': (e, send) => {
      try {
        daemon.untrustChatFolder(e.chatId);
      } catch (err) {
        logger.warn({ chatId: e.chatId, err: String(err) }, 'folder not untrusted');
        send(chatErrorFrame(e.chatId, 'folder_untrust_failed', (err as Error).message));
      }
    },
    'chat.spawn_request': (e, send) => handleSpawnRequest(e, services, send),
    // Taken, not finished: the server's inbox position is acknowledged once the message is accepted.
    'chat.input': (e) =>
      e.answers
        ? daemon.decisions.answer(e)
        : submitWithGoal(daemon, e.goal, chatInputToSendOptions(e)),
    'hook.agent_response_outcome': (e) => daemon.agentHooks.handleOutcome(e),
    'chat.held_input_expired': (e) =>
      daemon.chatEvents.heldInputExpired(e.chatId, e.text, e.hostName),
    'chat.host_offline_span': (e) =>
      daemon.chatEvents.hostOffline(e.chatId, e.hostName, e.from, e.to),
    'chat.fork_request': (e) =>
      daemon.admission.untilAccepted(e.chatId, e.localId, () =>
        daemon.branches.fork({
          chatId: e.chatId,
          seq: e.seq,
          message: e.message,
          localId: e.localId,
          ...(e.attachments !== undefined ? { attachments: e.attachments } : {}),
          ...(e.disabledTools !== undefined ? { disabledTools: e.disabledTools } : {}),
          ...(e.forkPoint !== undefined ? { forkPoint: e.forkPoint } : {}),
        }),
      ),
    'chat.side_request': (e) =>
      daemon.admission.untilAccepted(e.chatId, e.localId, () =>
        daemon.branches.sideChat({
          chatId: e.chatId,
          seq: e.seq,
          message: e.message,
          localId: e.localId,
          ...(e.branchId !== undefined ? { branchId: e.branchId } : {}),
          ...(e.forkPoint !== undefined ? { forkPoint: e.forkPoint } : {}),
        }),
      ),
    'chat.branch_switch_request': (e) => daemon.branches.switchTo(e.chatId, e.branchId),
    'chat.branch_rename_request': (e) => daemon.branches.rename(e.chatId, e.branchId, e.name),
    'chat.send_back_request': async (e, send) => {
      const result = await daemon.branches.sendBackToParent(e.chatId, e.branchId);
      if (!result.ok) send(chatErrorFrame(e.chatId, 'send_back_failed', result.error));
    },
    // A card settled elsewhere (a second surface, a double tap) is stale, not a fault: the state frame already shows it settled.
    'chat.decision_request': async (e) => {
      const { type: _t, chatId, decisionId, from, ...action } = e;
      try {
        await chats.decision(chatId, decisionId, action, from);
      } catch (err) {
        if ((err as { code?: string }).code !== 'decision_not_open') throw err;
        logger.info({ chatId, decisionId }, 'decision already settled; answer ignored');
      }
    },
    'chat.question_activity': (e) => daemon.permissions.noteQuestionActivity(e.chatId),
    // Fire-and-forget from the server: a refusal (mid-turn) is logged and dropped.
    'chat.rotate_request': (e) => {
      try {
        daemon.specialThread.rotate(e.chatId);
      } catch (err) {
        logger.warn(
          { chatId: e.chatId, err: (err as Error).message },
          'chat.rotate_request: rotation refused',
        );
      }
    },
    // The result goes back over the same link, never blocking the sender.
    'manager.finished_run': async (e, send) =>
      send(await daemon.specialThread.deliverFinished(e, services.peekFromServer)),
    'patch.browser_view.watch': (e) =>
      browser.handoff.watch(e.chatId, e.tabId, e.watch, {
        viewerId: e.viewerId,
        ...(e.viewport !== undefined ? { viewport: e.viewport } : {}),
      }),
    // The user's own input is handed straight to the page, never logged.
    'patch.browser_view.input': (e) => void browser.handoff.viewInput(e.chatId, e.tabId, e.input),
    'patch.browser_view.drive': (e) => void browser.viewDrive(e.chatId, e.tabId, e.driver),
    'patch.browser_view.open': (e) => void browser.viewOpen(e.chatId, e.url),
    'patch.browser_view.stop': (e) => void browser.viewStop(e.chatId),
    'patch.screen_control.drive': (e) => daemon.screen.session.drive(e.chatId, e.action),
    'patch.browser_handoff.input': (e) =>
      void browser.handoff.input(e.chatId, e.handoffId, e.input),
    'patch.browser_handoff.control': (e) =>
      browser.handoff.control(e.chatId, e.action, e.handoffId),
    // The SDK runs in bypassPermissions mode, so the call already ran: an edit leaves a paper-trail tool_call.
    'chat.permission_response': (e) =>
      daemon.permissions.respond({
        requestId: e.requestId,
        ...(e.chatId !== undefined ? { chatId: e.chatId } : {}),
        decision: e.decision ?? (e.approve ? 'approve' : 'deny'),
        fromApp: true,
        ...(e.level !== undefined ? { level: e.level } : {}),
        ...(e.editedNewString !== undefined && e.editedNewString !== null
          ? { editedNewString: e.editedNewString }
          : {}),
        ...(e.reason !== undefined && e.reason.trim() !== ''
          ? { userReason: e.reason.trim() }
          : {}),
      }),
  } as FrameTable;
  return guardAll(table, daemon, logger);
}

function errorCode(err: unknown): ChatErrorCode {
  if (err instanceof FolderNotFoundError) return 'folder_not_found';
  if (err instanceof NoModelCatalogueError) return 'no_model_catalogue';
  if (err instanceof ChatNotFoundError) return 'chat_not_found';
  if (err instanceof SpeechNotSetUpError) return 'speech_not_set_up';
  return 'sdk_error';
}

/** A rejected operation answers with a `chat.error` on the chat it named, and is always logged. */
function guardAll(table: FrameTable, daemon: Daemon, logger: Logger): FrameTable {
  const guard =
    (handler: (event: WireEvent, send: Sender) => unknown) =>
    async (event: WireEvent, send: Sender): Promise<void> => {
      try {
        await handler(event, send);
      } catch (err) {
        const code = errorCode(err);
        const message = err instanceof Error ? err.message : String(err);
        // A spawn's chat id is pre-allocated by the server and rides on the request, so its waiter can match.
        const named = (event as { chatId?: unknown }).chatId;
        const chatId =
          typeof named === 'string'
            ? named
            : event.type === 'chat.spawn_request'
              ? 'pending-spawn'
              : undefined;
        logger.warn(
          { op: event.type, chatId: chatId ?? 'none', errorCode: code, err: message },
          'ws-control: op rejected',
        );
        // A finished-chats delivery is not about any one chat: its failure is its own result.
        if (event.type === 'manager.finished_run') {
          send({
            type: 'manager.finished_result',
            runId: event.runId,
            delivered: 0,
            error: message,
          });
          return;
        }
        // Any other chat-less op has nothing to attach an error to.
        if (chatId === undefined) return;
        send({
          type: 'chat.error',
          chatId,
          error: { code, message },
          // Allocated through the chat's own sequence when it is known, so the error is monotonic and persisted.
          seq: daemon.events.allocErrorSeq(chatId),
          // A message this host would not take at all: the server stops showing it as held.
          ...(event.type === 'chat.input' ? { rejectedLocalId: event.localId } : {}),
        });
      }
    };
  return Object.fromEntries(
    Object.entries(table).map(([type, handler]) => [type, guard(handler as never)]),
  );
}
