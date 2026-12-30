import {
  type ChatErrorCode,
  type ChatSender,
  type DecisionAction,
  type GoalSetInput,
  type WireEvent,
} from '@patch/wire';
import { isPersonsMessage } from '../chat/turnRequest.js';
import { ChatNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import type { SendInputOptions } from '../sendOptions.js';
import type { StopActor } from '../turnControl.js';

type Wake = Parameters<Daemon['wakes']['schedule']>[1];

export interface StopOptions {
  by: StopActor;
  /** Stop just this side branch's turn. */
  branchId?: string;
  /** Stop every side branch's turn along with the chat's own. */
  withBranches?: boolean;
}

/** Delivers a message, arming `goal` on the chat first when there is one. */
export async function submitWithGoal(
  daemon: Pick<Daemon, 'goals' | 'admission'>,
  goal: string | undefined,
  input: SendInputOptions,
): Promise<void> {
  if (goal !== undefined) {
    await daemon.goals.setProse(input.chatId, goal, input.restricted, isPersonsMessage(input));
  }
  await daemon.admission.submitInput(input);
}

/** Chat commands shared by the link and control API; take an id or unique prefix, throw ChatNotFoundError. */
export function createChatCommands(
  daemon: Daemon,
  logger: { info: (obj: object, msg: string) => void },
) {
  const target = (idOrPrefix: string): string => {
    const state = daemon.chatState.resolve(idOrPrefix);
    if (!state) throw new ChatNotFoundError(idOrPrefix);
    return state.chatId;
  };
  return {
    /** The chat id for an id or prefix, or undefined when this host has no such chat. */
    find: (idOrPrefix: string): string | undefined => daemon.chatState.resolve(idOrPrefix)?.chatId,

    /** False when the chat's provider cannot interrupt: the refusal is already on the chat. */
    async stop(id: string, opts: StopOptions): Promise<boolean> {
      const chatId = target(id);
      if (daemon.refuseUnlessCapable(chatId, 'interrupt')) return false;
      if (opts.branchId !== undefined)
        await daemon.sessionTurns.stopBranch(chatId, opts.branchId, opts.by);
      else if (opts.withBranches) {
        await daemon.sessionTurns.stopOthers(chatId, opts.by);
        await daemon.stopChat(chatId, opts.by);
      } else await daemon.stopChat(chatId, opts.by);
      return true;
    },
    /** Stop one item of the chat's running list, whatever it is. */
    stopRunning: (id: string, itemId: string) => daemon.running.stop(target(id), itemId),
    /** True when a usage-limit pause was waiting. Logged either way, so "I pressed it and nothing happened" is answerable. */
    resumeNow(id: string): boolean {
      const chatId = target(id);
      const resumed = daemon.sessionTurns.resumeNow(chatId);
      logger.info({ chatId, resumed }, 'manual resume from a usage-limit pause');
      return resumed;
    },
    /** True when the chat had a failed turn to continue. */
    continueTurn: (id: string): Promise<boolean> => daemon.continueChat(target(id)),
    resume: (id: string) => daemon.resumeChat(target(id)),
    async promote(id: string, localId: string, forSurfaceId: string | undefined): Promise<void> {
      const chatId = target(id);
      if (daemon.sessionTurns.promotable(chatId, localId, forSurfaceId)) {
        await daemon.promoteInput(chatId, localId);
      }
    },
    edit: (id: string, localId: string, message: string, forSurfaceId: string | undefined) =>
      daemon.sessionTurns.edit(target(id), localId, message, forSurfaceId),
    unqueue: (id: string, localId: string, forSurfaceId: string | undefined) =>
      daemon.sessionTurns.unqueue(target(id), localId, forSurfaceId),

    archive: (id: string, archived: boolean) => daemon.lifecycle.setArchived(target(id), archived),
    disable: (id: string, disabled: boolean) => daemon.lifecycle.setDisabled(target(id), disabled),
    pin: (id: string, pinned: boolean) => daemon.lifecycle.setPinned(target(id), pinned),
    hide: (id: string, hidden: boolean) => daemon.lifecycle.setHidden(target(id), hidden),
    remove: (id: string, deleted: boolean) => daemon.lifecycle.setDeleted(target(id), deleted),
    rename: (id: string, name: string | null) => daemon.lifecycle.setName(target(id), name),
    reminder: (
      id: string,
      reminder: string | null,
      every: Parameters<Daemon['lifecycle']['setReminder']>[2],
    ) => daemon.lifecycle.setReminder(target(id), reminder, every),
    reportSeen: (id: string) => daemon.lifecycle.reportSeen(target(id)),

    snooze: (id: string, until: number | null, opts?: { setId?: string }) =>
      daemon.snooze.set(target(id), until, opts),
    clearSnoozeBack: (id: string) => daemon.snooze.clearBack(target(id)),

    goal: (id: string, goals: GoalSetInput | null, byPerson: boolean) =>
      daemon.goals.set(target(id), goals, undefined, byPerson),
    todos: (id: string, todos: Parameters<Daemon['todos']['set']>[1], byPerson: boolean) =>
      daemon.todos.set(target(id), todos, byPerson),
    decision: (id: string, decisionId: string, action: DecisionAction, from?: ChatSender) =>
      daemon.decisions.settle(target(id), decisionId, action, { from }),
    /** `null` cancels the chat's pending wake. */
    loop: (id: string, wake: Wake | null, byPerson: boolean) => {
      const chatId = target(id);
      if (wake === null) daemon.wakes.cancel(chatId);
      else daemon.wakes.schedule(chatId, wake, byPerson);
    },

    setModel: async (id: string, model: string, opts?: { retry?: boolean }) =>
      daemon.settings.setModel(target(id), model, opts),
    setEffort: async (id: string, effort: Parameters<Daemon['settings']['setEffort']>[1]) =>
      daemon.settings.setEffort(target(id), effort),
  };
}

export type ChatCommands = ReturnType<typeof createChatCommands>;

type FrameType = WireEvent['type'];
type Row<T extends FrameType> = (
  chats: ChatCommands,
  event: Extract<WireEvent, { type: T }>,
) => unknown;

const personAsked = (e: { origin?: 'machine' | undefined }): boolean => e.origin === undefined;

/** The `chat.*` frames that are one command each. */
export const chatFrames = {
  'chat.stop_request': (c, e) =>
    c.stop(e.chatId, {
      by: 'user',
      ...(e.branchId !== undefined ? { branchId: e.branchId } : { withBranches: true }),
    }),
  'chat.running_stop': (c, e) => c.stopRunning(e.chatId, e.itemId),
  'chat.continue_request': (c, e) => c.continueTurn(e.chatId),
  'chat.resume_now_request': (c, e) => c.resumeNow(e.chatId),
  'chat.edit_queued_request': (c, e) => c.edit(e.chatId, e.localId, e.message, e.forSurfaceId),
  'chat.promote_request': (c, e) => c.promote(e.chatId, e.localId, e.forSurfaceId),
  'chat.unqueue_request': (c, e) => c.unqueue(e.chatId, e.localId, e.forSurfaceId),
  'chat.resume_request': (c, e) => c.resume(e.chatId),
  'chat.pin_request': (c, e) => c.pin(e.chatId, e.pinned),
  'chat.archive_request': (c, e) => c.archive(e.chatId, e.archived),
  'chat.disable_request': (c, e) => c.disable(e.chatId, e.disabled),
  'chat.hide_request': (c, e) => c.hide(e.chatId, e.hidden),
  'chat.delete_request': (c, e) => c.remove(e.chatId, e.deleted),
  'chat.rename_request': (c, e) => c.rename(e.chatId, e.name),
  'chat.reminder_request': (c, e) => c.reminder(e.chatId, e.reminder, e.every ?? null),
  'chat.report_seen_request': (c, e) => c.reportSeen(e.chatId),
  'chat.snooze_request': (c, e) =>
    c.snooze(e.chatId, e.snoozedUntil, e.setId !== undefined ? { setId: e.setId } : {}),
  'chat.snooze_back_clear_request': (c, e) => c.clearSnoozeBack(e.chatId),
  'chat.goal_request': (c, e) => c.goal(e.chatId, e.goals, personAsked(e)),
  'chat.todos_request': (c, e) => c.todos(e.chatId, e.todos, personAsked(e)),
  'chat.decision_request': (c, { type: _t, chatId, decisionId, from, ...action }) =>
    c.decision(chatId, decisionId, action, from),
  'chat.loop_request': (c, e) =>
    c.loop(
      e.chatId,
      e.loop === null
        ? null
        : {
            message: e.loop.message,
            ...(e.loop.every !== undefined ? { every: e.loop.every } : {}),
            ...(e.loop.at !== undefined ? { at: e.loop.at } : {}),
            ...(e.loop.in !== undefined ? { in: e.loop.in } : {}),
            ...(e.loop.notAfter !== undefined ? { notAfter: e.loop.notAfter } : {}),
          },
      personAsked(e),
    ),
} satisfies { [T in FrameType]?: Row<T> };

/** The out-of-band `chat.error` frame every refusal on the link is answered with. */
export function chatErrorFrame(chatId: string, code: ChatErrorCode, message: string): WireEvent {
  return { type: 'chat.error', chatId, error: { code, message } };
}
