import React from 'react';
import type { OutboxFile } from '@patch/outbox';
import { errorCopy, modelHasCapability, sendLabel, stopOffered, stopWarning } from '@patch/wire';
import type { HookRunResult } from '@patch/wire/hooks';
import { SEND_CONFIRM_TIMEOUT_MS } from '@patch/wire/pending-confirm';
import { api } from '../../api/rest';
import { checkHeld } from '../../lib/hookGate';
import { enablePushNotifications } from '../../lib/push';
import { addToTodo } from '../../lib/addToTodo';
import { runSlashCommand } from '../../lib/slashCommands';
import type { PendingAttachment } from '../../stores/composerAttachmentStore';
import {
  type ChatRow,
  hostOutage,
  isRunning,
  markDictatedSend,
  outbox,
  submitChange,
  useChatStore,
  useDeliveryState,
  usePendingConfirm,
  usePresenceStore,
  useNow,
} from '@patch/client';
import { sendMessage } from '../../lib/outbox';
import { useUiStore } from '../../stores/uiStore';
import { writeGoal } from '../../lib/chatMeta';
import { showGoalEditor } from '../goal/GoalEditorSheet';
import type { HostLink } from './useHostLink';
import type { MicState } from './useDictation';
import { toOutboxFile, type Attachments } from './useAttachments';
import type { ComposerDraft, ComposerEdit } from './useComposerDraft';
import { confirmDestructive } from '../../lib/dialogs';

/** How a send differs from a plain one. */
export interface SendFlags {
  /** Dictation sent it by itself. */
  dictated?: boolean;
  /** Wait for the running turn to end. */
  afterTurn?: boolean;
  /** Interrupt the running turn so this one runs next. */
  interrupt?: boolean;
}

/** A send the hooks blocked, parked until the user picks Use suggestion / Edit / Send anyway. */
interface HookBlock {
  text: string;
  files: OutboxFile[];
  results: HookRunResult[];
  flags: SendFlags;
}

/**
 * Sending the composer: the turn goes to the outbox (lib/outbox.ts), which
 * stores it, echoes it, uploads its files and delivers in order, so it survives
 * this composer unmounting. A turn into an existing chat is held there while the
 * hooks check it (spec/20-hooks.md). The box stays editable meanwhile, so only
 * the draft that was sent is cleared, and anything typed since is the next message.
 */
export function useSendPipeline({
  chatId,
  d,
  att,
  row,
  hostId,
  accountBackend,
  edit,
  sendTarget,
  sendRequest,
  onSent,
  link,
  micState,
  wordsHeld,
  requestDictationSend,
  chooseModel,
}: {
  chatId: string;
  d: ComposerDraft;
  att: Attachments;
  row: ChatRow | undefined;
  hostId: string | null;
  accountBackend: string;
  edit: ComposerEdit | undefined;
  sendTarget: (() => Promise<string | null>) | undefined;
  sendRequest: number;
  onSent: ((chatId: string) => void) | undefined;
  link: HostLink;
  micState: MicState;
  /** A recording waits to be read again: Send waits for its words rather than send without them. */
  wordsHeld: boolean;
  requestDictationSend(): void;
  chooseModel(modelId: string): void;
}) {
  const { linkDown, daemon } = link;
  const running = isRunning(row);

  // One press at a time: a new chat's first send waits on the chat being created.
  const [resolving, setResolving] = React.useState(false);
  const [hookBlock, setHookBlock] = React.useState<HookBlock | null>(null);
  // A send clears the draft at once, but the host showing the turn running
  // (what lets Stop take over) arrives a moment later: without this the gap
  // reads as a dead Send button. Ended by the turn running or by the message
  // being queued or failing; the timer only bounds a host that stays silent.
  const pendingSend = usePendingConfirm<string>({
    settled: () => running,
    timeoutMs: SEND_CONFIRM_TIMEOUT_MS,
  });
  const pendingLocalId = pendingSend.pending ? pendingSend.shown('') : null;
  const notSent = useDeliveryState(chatId, pendingLocalId ?? '').phase === 'notSent';
  React.useEffect(() => {
    if (pendingLocalId === null) return;
    if (notSent) {
      pendingSend.observed();
      return;
    }
    const queued = (): boolean =>
      (useChatStore.getState().timelines[chatId] ?? []).some(
        (e) => e.kind === 'message' && e.localId === pendingLocalId && e.queued === true,
      );
    return useChatStore.subscribe(() => {
      if (queued()) pendingSend.observed();
    });
  }, [chatId, pendingLocalId, notSent]);

  /** The sent text leaves the box; anything typed on after it stays as the next message. */
  function clearSent(draftAtSend: string): void {
    const now = d.draftRef.current;
    if (now === draftAtSend) d.updateDraft('');
    // Edited somewhere inside what was sent, there is no telling what is left, so it all stays.
    else if (now.startsWith(draftAtSend)) d.updateDraft(now.slice(draftAtSend.length).trimStart());
  }

  /** Hand one turn to the outbox; its files and the sent draft belong to it from here. */
  async function sendTurn(
    target: string,
    text: string,
    pending: PendingAttachment[],
    draftAtSend: string,
    flags: SendFlags,
    checkHooks: boolean,
  ): Promise<boolean> {
    const files = pending.map((a) => toOutboxFile(a, sendTarget !== undefined));
    const localId = await sendMessage(target, text, files, {
      ...(checkHooks ? { held: true } : {}),
      ...(sendTarget !== undefined ? { draftId: chatId } : {}),
      ...(flags.afterTurn ? { afterTurn: true } : {}),
      ...(flags.interrupt ? { interrupt: true } : {}),
    });
    if (localId === null) return false;
    if (flags.dictated) markDictatedSend(localId);
    // A send with an attachment gets its own feedback from the message's Uploading status.
    if (!running && pending.length === 0) pendingSend.request(localId);
    // The first message is when a reply you might not be watching for becomes
    // possible: ask for notifications now (once per session).
    void enablePushNotifications().catch((e: Error) =>
      console.error('push registration:', e.message),
    );
    clearSent(draftAtSend);
    if (pending.length > 0) {
      const removed = att.detach(pending.map((a) => a.key));
      const ready = removed.filter((a) => a.status === 'uploaded').map((a) => a.key);
      // A new-chat draft is discarded wholesale once it spawns.
      if (sendTarget === undefined && ready.length > 0) {
        api.detachAttachments(target, ready).catch((err: Error) => {
          console.error('draft attachment release:', err.message);
        });
      }
    }
    if (checkHooks) {
      let blocked = false;
      void checkHeld(target, localId, (results) => {
        blocked = true;
        outbox.discard(target, localId);
        pendingSend.clear();
        const typed = d.draftRef.current;
        d.updateDraft(typed.length === 0 ? text : `${text}\n${typed}`);
        setHookBlock({ text, files, results, flags });
      }).then(() => {
        if (!blocked) onSent?.(target);
      });
    }
    return true;
  }

  /** The new chat's first send: create the chat, then send into it. */
  async function sendIntoNewChat(
    text: string,
    pending: PendingAttachment[],
    draftAtSend: string,
    flags: SendFlags,
  ): Promise<void> {
    setResolving(true);
    try {
      const target = await sendTarget!();
      if (target !== null && (await sendTurn(target, text, pending, draftAtSend, flags, false))) {
        onSent?.(target);
      }
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.title('chatNotCreated'), { detail: e as Error });
    } finally {
      setResolving(false);
    }
  }

  function sendDraft(flags: SendFlags = {}): void {
    if (resolving) return;
    if (edit) {
      edit.onSave(d.draftRef.current.trim());
      return;
    }
    // The ref, not state: a dictated send lands its words in the same tick.
    const draftAtSend = d.draftRef.current;
    const text = draftAtSend.trim();
    const pending = att.all;
    if (!text && pending.length === 0) return;
    if (sendTarget !== undefined) {
      void sendIntoNewChat(text, pending, draftAtSend, flags);
      return;
    }
    // No link guard: a send into an existing chat while the link is down is
    // queued and flushed on reconnect (spec/12).
    const command = runSlashCommand(text, {
      chatId,
      hostId: row?.hostId ?? null,
      reminder: row?.reminder ?? null,
      reminderEvery: row?.reminderEvery ?? null,
      clearGoal: () => void writeGoal(chatId, null),
      // The editor confirms the goals, then the text goes as the turn.
      editGoal: (goal, message) =>
        showGoalEditor({
          chatId,
          text: goal,
          onConfirmed: () =>
            message !== '' && void sendTurn(chatId, message, pending, draftAtSend, flags, true),
        }),
      setReminder: (r, every) => useChatStore.getState().setReminder(chatId, r, every),
      clearTimeline: () => useChatStore.getState().clearTimeline(chatId),
      chooseModel,
      pushError: (t, o) => useUiStore.getState().pushError(t, o),
      api,
    });
    if (command.handled) {
      d.updateDraft('');
      return;
    }
    void sendTurn(chatId, text, pending, draftAtSend, flags, true);
  }

  // Send while dictating ends the dictation and sends it with anything typed.
  const submit = (): void => {
    if (micState !== 'idle' || wordsHeld) requestDictationSend();
    else sendDraft();
  };

  // A resend from the new-chat screen (bumped `sendRequest`) sees the latest draft and picks.
  const sendDraftRef = React.useRef(sendDraft);
  sendDraftRef.current = sendDraft;
  const lastSendRequest = React.useRef(sendRequest);
  React.useEffect(() => {
    if (sendRequest === lastSendRequest.current) return;
    lastSendRequest.current = sendRequest;
    sendDraftRef.current();
  }, [sendRequest]);

  // No credit on any account that could run this chat: Send still works, the
  // host parks the turn until the pool refills, so this only changes the label.
  const hostAccounts = usePresenceStore((s) =>
    hostId ? (s.hosts[hostId]?.accounts[accountBackend]?.accounts ?? null) : null,
  );
  const outage = hostOutage(
    (hostAccounts ?? []).filter((a) => !('kind' in a && a.kind === 'apiKey')),
  );
  // Ticks only while out of credit, so Send comes back by itself once the pool refills.
  useNow(outage !== null);

  const nothingToSend = d.draft.trim().length === 0 && att.all.length === 0;
  const sendDisabled = !edit && (resolving || (nothingToSend && micState === 'idle' && !wordsHeld));
  const busy = resolving || pendingSend.pending;

  return {
    sendDraft,
    submit,
    busy,
    linkDown,
    /** Greyed out, as opposed to held busy while something is under way. */
    looksInactive: sendDisabled && !busy,
    sendDisabled,
    resolving,
    hookBlock,
    sendAnyway(): void {
      const b = hookBlock;
      setHookBlock(null);
      if (!b) return;
      clearSent(b.text);
      void sendMessage(chatId, b.text, b.files, {
        ...(b.flags.afterTurn ? { afterTurn: true } : {}),
        ...(b.flags.interrupt ? { interrupt: true } : {}),
      }).then((localId) => {
        if (localId !== null) onSent?.(chatId);
      });
    },
    /** The files of a blocked turn come back to the composer to be edited with it. */
    reattach(): void {
      const b = hookBlock;
      setHookBlock(null);
      if (!b) return;
      att.add(
        b.files.flatMap((f) =>
          f.source
            ? [
                {
                  uri: f.source,
                  name: f.name,
                  mimeType: f.mimeType,
                  width: f.width,
                  height: f.height,
                },
              ]
            : [],
        ),
      );
    },
    /** The long-press menu on Send: only an existing chat has a running turn to wait for or interrupt, and a loop and todo list to add to. */
    menu:
      !edit && sendTarget === undefined
        ? {
            empty: nothingToSend,
            canInterrupt: modelHasCapability(row?.model, 'interrupt'),
            canSchedule: att.all.length === 0,
            canTodo: micState === 'idle',
          }
        : null,
    /** One message at a later time (a one-shot loop). A time already past is refused by the sheet's parser. */
    async schedule(at: number): Promise<boolean> {
      const text = d.draftRef.current.trim();
      if (!text) return false;
      try {
        await api.setLoop(chatId, { message: text, at: new Date(at).toISOString() });
      } catch (e) {
        useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e as Error });
        return false;
      }
      d.updateDraft('');
      return true;
    },
    async addToTodo(): Promise<void> {
      const text = d.draftRef.current.trim();
      const files = att.all;
      if (!text && files.length === 0) return;
      try {
        await addToTodo(chatId, text, files, att.waitForOwnUpload);
      } catch (e) {
        useUiStore.getState().pushError(errorCopy.failed('add task'), { detail: e as Error });
        return;
      }
      d.updateDraft('');
      const released = att.detach(files.map((a) => a.key));
      const ready = released.filter((a) => a.status === 'uploaded').map((a) => a.key);
      if (ready.length > 0) {
        api.detachAttachments(chatId, ready).catch((err: Error) => {
          console.error('draft attachment release:', err.message);
        });
      }
    },
    /** Stop replaces Send while a turn runs and there is nothing to send. */
    showStop:
      !edit &&
      modelHasCapability(row?.model, 'interrupt') &&
      (stopOffered(row?.chatStatus) || pendingSend.pending) &&
      !resolving &&
      nothingToSend &&
      micState === 'idle',
    stop(): void {
      const go = (): void => {
        pendingSend.clear();
        submitChange('chat.stop', {
          chatId,
          ...(row?.chatStatus?.turnId !== undefined ? { turnId: row.chatStatus.turnId } : {}),
        }).catch((e: unknown) =>
          useUiStore.getState().pushError(errorCopy.failed('stop'), { detail: e as Error }),
        );
      };
      const warning = stopWarning(row?.runningAgents);
      if (!warning) {
        go();
        return;
      }
      confirmDestructive({
        title: warning.title,
        message: warning.message,
        action: 'Stop',
        onConfirm: go,
      });
    },
    sendLabel: (): string =>
      sendLabel(row?.chatStatus, d.draft.trim().length > 0) ??
      (outage !== null
        ? 'Send message (queued until usage resets)'
        : resolving
          ? 'Sending — creating the chat'
          : pendingSend.pending
            ? 'Sending…'
            : linkDown || daemon !== 'online'
              ? 'Send message (queued until the agent reconnects)'
              : running
                ? 'Send message (queued after the current turn)'
                : 'Send message'),
  };
}

export type SendPipeline = ReturnType<typeof useSendPipeline>;
