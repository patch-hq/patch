// What a person can change while the link is down. Each kind carries an absolute value (set pinned,
// set the name, read up to the newest, snooze until T) or an id the device chose, so sending it twice
// does no harm, and says how it reads on screen before the server has taken it.

import type { ChatRow } from '../chat/row.js';
import { newRow } from '../chat/rows.js';
import {
  editedGoal,
  errorCopy,
  taskOpFrame,
  type TaskOp,
  type CallCommandEvent,
  type ChatForkRequestEvent,
  type ChatInputEvent,
  type ChatSendBackRequestEvent,
  type ChatSideRequestEvent,
  type ChatPermissionResponseEvent,
  type ChatAccountRequestEvent,
  type ChatEffortRequestEvent,
  type ChatModelRequestEvent,
  type ChatSettingsEvent,
  type WireEvent,
  type GoalSetInput,
  type MeetingControlRequestEvent,
} from '@patch/wire';
import { TryLater } from '@patch/outbox';
import { createSignal } from '../connection/signal.js';
import { deepEqual } from '../lib/deepEqual.js';
import { platform } from '../platform.js';
import { ApiError } from '../rest/request.js';
import { TRY_LATER_CODES } from '../delivery/tryLater.js';
import { api, type PadCreateBody } from '../rest/endpoints/index.js';
import { changeFrames, HostBack } from './frames.js';
import { spawnOutcome } from './spawnOutcome.js';

type Spawn = Parameters<typeof api.createChat>[0] & { chatId: string };

/** What a device says of a direct call it has ended (`POST /api/voice/direct/end`). */
export interface DirectCallEnded {
  chatId: string;
  callId: string;
  startedAt: number;
  endedAt: number;
  usage: unknown;
}

/** A report this late says when the call ended; a prompt one lets the server's clock say it, which every server takes. */
const ENDED_LATE_MS = 60_000;

interface Kind<B> {
  lane(body: B): string;
  send(body: B, signal: AbortSignal, id: string): Promise<unknown>;
  /** The chat's row as it reads with this change applied; `at` is when the person made it. */
  apply?(row: ChatRow, body: B, at: number): ChatRow;
  /** A change of this kind replaces the one still waiting in its lane. */
  replaces?: true;
  /** The id the change goes by on the server, when the device chose one. */
  idOf?(body: B): string;
  /** Removes something: the thing already being gone is the change done, not a refusal. */
  deletes?: true;
  /** Kept in step for the person, not something they did: not counted among what waits or is not sent. */
  background?: true;
}

/** How long a call being started or answered may take to reach its host: as long as a dial may (spec/07 § Fixed timings). */
export const CALL_REACH_MS = 15_000;
const CALL_RETRY_MS = 250;

/** A call this surface asked to start or answer will not begin: the command was refused. */
export const callStartRefused = createSignal<void>();

const kind = <B>(k: Kind<B>): Kind<B> => k;

/** A frame the server takes over the socket, as a change under the change's own id: done when the server says it has it. */
const frame = changeFrames.send;

/** The host's `chat.permission_response` echo is the answer's own done: the server's say-so is only that it holds it. */
export const answerLane = (chatId: string | undefined, requestId: string): string =>
  `${chatId ?? 'chat'}/answer/${requestId}`;

/** A deny has an id of its own: under the approval's, the server takes it for a repeat of an approval it already passed on. */
export const answerId = (requestId: string, approve: boolean): string =>
  approve ? requestId : `${requestId}/deny`;

/** What a person sends to one side thread, in the order they sent it. */
export const sideLane = (chatId: string, branchId: string): string => `${chatId}/side/${branchId}`;

export const changeKinds = {
  /** A draft's text, or its removal, as the server should now hold it; the last edit in the lane is the one that matters. */
  'draft.sync': kind<{ lane: string; event: WireEvent }>({
    lane: (b) => b.lane,
    replaces: true,
    background: true,
    // `at` was fixed when the person made the edit; `sentAt` is this clock as it leaves (stamped when the frame is
    // written, not now), so the server can place the edit on its own clock, and the newest edit wins whatever order
    // the writes arrive in. A server that does not say it reads them is sent the write without: it would refuse it.
    send: (b, signal, id) => frame(id, b.event, signal, { draftTimes: true }),
  }),
  /**
   * An answer to a permission or question card. The card resolves the moment it is tapped, so the answer is held
   * until the host echoes the request (sent for an expiry too). A repeat of it, here or on redelivery, is one
   * entry, and the host answers a repeat with the same echo.
   */
  'chat.answer': kind<ChatPermissionResponseEvent>({
    lane: (b) => answerLane(b.chatId, b.requestId),
    idOf: (b) => answerId(b.requestId, b.approve),
    send: async (b, signal, id) => {
      // Whatever ends this attempt stops waiting for the echo: a change held for the host must not leave one behind.
      const attempt = new AbortController();
      try {
        for (;;) {
          const echo = changeFrames.awaitEcho(
            b.requestId,
            b.chatId,
            AbortSignal.any([signal, attempt.signal]),
          );
          try {
            await frame(id, b, signal);
            await echo;
            return;
          } catch (e) {
            // The host came back without echoing: it may have lost the answer, and it echoes a repeat.
            if (!(e instanceof HostBack)) throw e;
          }
        }
      } finally {
        attempt.abort();
      }
    },
  }),
  /** An edit that forks the chat at a message, under an id of its own: sending it again is the one fork, a second edit is another (`forkEdit`). */
  'chat.fork': kind<ChatForkRequestEvent>({
    lane: (b) => `${b.chatId}/fork`,
    idOf: (b) => b.localId,
    send: (b, signal, id) => frame(id, b, signal),
  }),
  /** Starts a side thread. Each has a lane of its own: one that is refused never holds another. */
  'chat.side': kind<ChatSideRequestEvent>({
    lane: (b) => `${b.chatId}/side/new/${b.localId}`,
    idOf: (b) => b.localId,
    send: (b, signal, id) => frame(id, b, signal),
  }),
  /** A message to a side thread. It draws no bubble in the main chat, so it is a change and not a turn. */
  'chat.sideInput': kind<ChatInputEvent & { branchId: string }>({
    lane: (b) => sideLane(b.chatId, b.branchId),
    idOf: (b) => b.localId,
    send: (b, signal, id) => frame(id, b, signal),
  }),
  /** A side thread's conclusion goes to its parent once, after what was sent to the thread before it. */
  'chat.sendBack': kind<Omit<ChatSendBackRequestEvent, 'type'>>({
    lane: (b) => sideLane(b.chatId, b.branchId),
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.send_back_request', ...b }, signal),
  }),
  /**
   * What a person does to a meeting (start, pause, resume, end, tune, name a voice, delete). Each is kept and sent in
   * the order it was made, none replacing another: pausing and resuming are two things that happened. The hour a
   * change may wait applies to these and never to the meeting's audio, which is kept until the host has it.
   */
  'meeting.control': kind<Omit<MeetingControlRequestEvent, 'type'>>({
    lane: (b) => `${b.chatId}/meeting`,
    // `at` is when the button was pressed; `sentAt` is this clock when it leaves, so the host can place the press on its own.
    send: (b, signal, id) =>
      frame(
        id,
        {
          type: 'meeting.control_request',
          ...b,
          ...(b.at !== undefined ? { sentAt: Date.now() } : {}),
        },
        signal,
      ),
  }),
  /** Read the clips a host holds that could not be read; the newest ask is the only one that matters. */
  'meeting.audioRetry': kind<{ chatId: string }>({
    lane: (b) => `${b.chatId}/meeting/retry`,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'meeting.audio_retry_request', ...b }, signal),
  }),
  /**
   * A command for a call: done when the server has handed it to the call's host. Now or never, so an away host
   * refuses it. Starting or answering is given CALL_REACH_MS from the press, whatever the link does and across a
   * restart of the app: past that the person has stopped waiting, and a call must not open by itself. A start on a chat
   * still being made waits for it, in the same time; if the chat is not made, its own line says why and the call ends quietly.
   */
  'call.command': kind<CallCommandEvent & { askedAt?: number }>({
    lane: (b) => `call/${b.callId ?? b.chatId ?? b.requestId}`,
    idOf: (b) => b.requestId,
    send: async ({ askedAt, ...b }, signal, id) => {
      const opens = b.op === 'start' || b.op === 'accept';
      const late = new AbortController();
      // A start kept by a version that did not say when it was asked is from an earlier run: its time has passed.
      const timer = opens
        ? setTimeout(
            () => late.abort(new Error(`Patch could not be reached in ${CALL_REACH_MS / 1000}s`)),
            Math.max(0, (askedAt ?? 0) + CALL_REACH_MS - Date.now()),
          )
        : undefined;
      const inTime = AbortSignal.any([signal, late.signal]);
      try {
        if (b.op === 'start' && b.chatId !== undefined) {
          const chat = await spawnOutcome(b.chatId, inTime);
          if (!chat.ok) {
            callStartRefused.emit();
            return;
          }
        }
        for (;;) {
          try {
            await frame(id, b, inTime, { live: true });
            return;
          } catch (e) {
            if (!opens || !(e instanceof TryLater) || signal.aborted || late.signal.aborted) {
              throw late.signal.aborted && e instanceof TryLater ? late.signal.reason : e;
            }
            // The link dropped under it: once more under the same id, a beat later, while there is time.
            await new Promise((again) => setTimeout(again, CALL_RETRY_MS));
          }
        }
      } catch (e) {
        if (e instanceof TryLater || signal.aborted) throw e;
        // A call cannot wait for the host, so it is not kept to send again: the person is told now.
        platform().toast.error(
          opens ? errorCopy.title('callNotStarted') : errorCopy.failed('send'),
          { detail: e as Error },
        );
        if (opens) callStartRefused.emit();
      } finally {
        clearTimeout(timer);
      }
    },
  }),
  /** A call that ended on this device, with what it used, for its cost and its line in the chat. Kept until the server has it: a call often ends because the link did. */
  'call.ended': kind<DirectCallEnded>({
    lane: (b) => `call/${b.callId}/ended/${b.startedAt}`,
    background: true,
    send: async ({ endedAt, ...b }, signal) => {
      const late = Date.now() - endedAt > ENDED_LATE_MS;
      try {
        await api.directCallEnded({ ...b, ...(late ? { endedAt } : {}) }, signal);
      } catch (e) {
        if (!(e instanceof ApiError) || TRY_LATER_CODES.includes(e.code)) throw e;
        // Refused (its chat is gone): there is nothing to send again and nothing for the person to do.
        console.error('call record:', e.message);
      }
    },
  }),
  'chat.spawn': kind<Spawn>({
    lane: (b) => b.chatId,
    idOf: (b) => b.chatId,
    send: (b, signal) => api.createChat({ ...b, localId: b.chatId }, signal),
  }),
  'chat.effort': kind<{ chatId: string; effort: ChatEffortRequestEvent['effort'] }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.effort_request', ...b }, signal),
  }),
  /**
   * Stop is in a lane of its own, so a message stuck ahead of it never holds it back. It names the turn the person
   * saw (`turnId`), so one held across a drop can only end that turn.
   */
  'chat.stop': kind<{ chatId: string; branchId?: string; turnId?: string }>({
    lane: (b) => `${b.chatId}/stop`,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.stop_request', ...b }, signal),
  }),
  /** What a person picked for the chat's next turn: the latest pick is the one that counts. */
  'chat.model': kind<Omit<ChatModelRequestEvent, 'type'>>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.model_request', ...b }, signal),
  }),
  'chat.settings': kind<Omit<ChatSettingsEvent, 'type'>>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.settings', ...b }, signal),
  }),
  'chat.account': kind<Omit<ChatAccountRequestEvent, 'type'>>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.account_request', ...b }, signal),
  }),
  /** Continue re-runs a cut-off turn; in a lane of its own, since it is not another message. */
  'chat.continue': kind<{ chatId: string; turnId?: string }>({
    lane: (b) => `${b.chatId}/continue`,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.continue_request', ...b }, signal),
  }),
  /** What a person does to one queued message; each message has its own lane, so one stuck never holds another. */
  'chat.unqueue': kind<{ chatId: string; localId: string }>({
    lane: (b) => `${b.chatId}/queued/${b.localId}`,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.unqueue_request', ...b }, signal),
  }),
  'chat.promote': kind<{ chatId: string; localId: string }>({
    lane: (b) => `${b.chatId}/queued/${b.localId}`,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.promote_request', ...b }, signal),
  }),
  'chat.queueEdit': kind<{ chatId: string; localId: string; message: string }>({
    lane: (b) => `${b.chatId}/queued/${b.localId}`,
    replaces: true,
    send: (b, signal, id) => frame(id, { type: 'chat.edit_queued_request', ...b }, signal),
  }),
  /** One edit of the areas and tasks. They share a lane, so an area made and then filled arrive in that order. */
  'task.op': kind<TaskOp>({
    lane: () => 'tasks',
    send: (b, signal, id) => frame(id, taskOpFrame(b), signal),
  }),
  'chat.assign': kind<{ chatId: string; taskId: string }>({
    lane: (b) => b.chatId,
    send: (b, signal, id) => frame(id, taskOpFrame({ kind: 'chat.assign', ...b }), signal),
  }),
  'chat.pin': kind<{ chatId: string; pinned: boolean }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.pinChat(b.chatId, b.pinned, signal),
    apply: (row, b, at) => ({ ...row, pinned: b.pinned, pinnedAt: b.pinned ? at : null }),
  }),
  'chat.rename': kind<{ chatId: string; name: string | null }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.renameChat(b.chatId, b.name, signal),
    apply: (row, b) => ({ ...row, name: b.name }),
  }),
  /** The whole goal as the person left it: the latest edit is the one that counts. */
  'chat.goal': kind<{ chatId: string; goals: GoalSetInput | null }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.setGoal(b.chatId, b.goals, signal),
    apply: (row, b, at) => {
      const goalSet = b.goals === null ? null : editedGoal(row.goalSet, b.goals, at * 1000);
      // A row that reads as the edit already is the same row: laying it over again changes nothing.
      return deepEqual(goalSet, row.goalSet) ? row : { ...row, goalSet };
    },
  }),
  'chat.read': kind<{ chatId: string }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.readChats([b.chatId], signal),
    apply: (row) =>
      row.lastMessageSeq === undefined ? row : { ...row, readSeq: row.lastMessageSeq },
  }),
  'chat.snooze': kind<{
    chatId: string;
    snoozedUntil: number | null;
    setId?: string;
  }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.snoozeChat(b.chatId, b.snoozedUntil, b.setId, signal),
    apply: (row, b) => ({ ...row, snoozedUntil: b.snoozedUntil }),
  }),
  'chat.hide': kind<{ chatId: string; hidden: boolean }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.hideChat(b.chatId, b.hidden, signal),
    apply: (row, b) => ({ ...row, hidden: b.hidden }),
  }),
  'chat.archive': kind<{ chatId: string; archived: boolean }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.archiveChat(b.chatId, b.archived, signal),
    apply: (row, b) => ({ ...row, status: b.archived ? 'archived' : 'active' }),
  }),
  'chat.delete': kind<{ chatId: string; deleted: boolean }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) =>
      b.deleted ? api.deleteChat(b.chatId, signal) : api.restoreChat(b.chatId, signal),
    apply: (row, b) => ({ ...row, status: b.deleted ? 'deleted' : 'active' }),
  }),
  'job.create': kind<{ id: string; body: object }>({
    lane: (b) => b.id,
    idOf: (b) => b.id,
    send: (b, signal) => api.createJob({ ...b.body, id: b.id }, signal),
  }),
  'job.patch': kind<{ id: string; body: object }>({
    lane: (b) => b.id,
    send: (b, signal) => api.patchJob(b.id, b.body, signal),
  }),
  'job.delete': kind<{ id: string }>({
    lane: (b) => b.id,
    deletes: true,
    send: (b, signal) => api.deleteJob(b.id, signal),
  }),
  /** A sequence's re-pointed steps, head outwards, then its removed ones: one change, so the order holds across jobs. */
  'job.sequence': kind<{
    head: string;
    patches: { id: string; body: object }[];
    deletes: string[];
  }>({
    lane: (b) => b.head,
    send: async (b, signal) => {
      for (const p of b.patches) await api.patchJob(p.id, p.body, signal);
      for (const id of b.deletes) {
        try {
          await api.deleteJob(id, signal);
        } catch (e) {
          if (!(e instanceof ApiError && e.isNotFound)) throw e;
        }
      }
    },
  }),
  'pad.patch': kind<{
    id: string;
    name?: string;
    device?: PadCreateBody['device'];
    share?: 'private' | 'link' | 'public';
  }>({
    lane: (b) => b.id,
    send: ({ id, ...patch }, signal) => api.patchPad(id, patch, signal),
  }),
  'view.mark': kind<{ id: string; itemId: string; verdict?: 'yes' | 'no' | null; note?: string }>({
    lane: (b) => b.id,
    send: ({ id, ...mark }, signal) => api.markView(id, mark, signal),
  }),
  'view.send': kind<{ id: string }>({
    lane: (b) => b.id,
    replaces: true,
    send: (b, signal) => api.sendView(b.id, signal),
  }),
};

export type ChangeName = keyof typeof changeKinds;
export type ChangeBody<N extends ChangeName> = Parameters<(typeof changeKinds)[N]['send']>[0];

/** The row a new chat reads as until the server has it. */
export const pendingChatRow = (spawn: Spawn): ChatRow => ({
  ...newRow(spawn.chatId, spawn.hostId, spawn.folder),
  name: spawn.name ?? null,
  model: spawn.model ?? null,
  ...(spawn.permissionMode ? { permissionMode: spawn.permissionMode } : {}),
});
