import React from 'react';
import {
  errorCopy,
  modelHasCapability,
  sendLabel,
  stopOffered,
  type AttachmentRef,
} from '@patch/wire';
import type { HookCheckResponse, HookRunResult } from '@patch/wire/hooks';
import { SEND_CONFIRM_TIMEOUT_MS } from '@patch/wire/pending-confirm';
import { api } from '../../api/rest';
import { getWs } from '../../api/ws';
import { markDictatedSend } from '../../lib/dictatedSends';
import { adviseNotes, checkHooks } from '../../lib/hookCheck';
import { enablePushNotifications } from '../../lib/push';
import { cancelHeld, releaseHeld, sendMessage, type OutgoingFile } from '../../lib/sendQueue';
import { usePendingConfirm } from '../../lib/usePendingConfirm';
import { addToTodo } from '../../lib/addToTodo';
import { runSlashCommand } from '../../lib/slashCommands';
import { useNow } from '../CallParts';
import { accountsOutage } from '../../lib/usage';
import {
  waitForAttachmentUpload,
  type PendingAttachment,
} from '../../stores/composerAttachmentStore';
import { useChatStore } from '../../stores/chatStore';
import { usePresenceStore } from '../../stores/presenceStore';
import { isRunning, type ChatRow } from '../../stores/types';
import { useUiStore } from '../../stores/uiStore';
import type { HostLink } from './useHostLink';
import type { MicState } from './useDictation';
import { toOutgoingFile, type Attachments } from './useAttachments';
import type { ComposerDraft, ComposerEdit } from './useComposerDraft';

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
  pending: PendingAttachment[];
  results: HookRunResult[];
  draftAtSend: string;
  flags: SendFlags;
}

interface SendOne {
  target: string;
  text: string;
  files: OutgoingFile[];
  pending: PendingAttachment[];
  hookResults?: HookRunResult[];
  draftAtSend?: string;
  /** The hook check still running: the turn is echoed now, delivery waits for the verdict. */
  check?: Promise<HookCheckResponse>;
  flags: SendFlags;
  /** Hold the busy styling until the host shows the turn running. */
  awaitRunning?: boolean;
}

/**
 * Sending the composer: echo at once, hook check alongside, delivery on its
 * verdict (spec/20-hooks.md). The message is in the stream the moment Send is
 * pressed, attachments from their local copies; lib/sendQueue.ts uploads and
 * delivers in send order, so it survives this composer unmounting. The send can
 * finish well after the press and the box stays editable, so only the draft
 * that was sent is cleared, and anything typed since is the next message.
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
  requestDictationSend(): void;
  chooseModel(modelId: string): void;
}) {
  const { linkDown, linkReason, daemon } = link;
  const running = isRunning(row);

  // A new-chat send waiting on the chat to be created.
  const [resolving, setResolving] = React.useState(false);
  const [hookChecking, setHookChecking] = React.useState(false);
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
  React.useEffect(() => {
    if (pendingLocalId === null) return;
    const ended = (): boolean =>
      (useChatStore.getState().timelines[chatId] ?? []).some(
        (e) =>
          e.kind === 'message' &&
          e.localId === pendingLocalId &&
          (e.queued === true || e.deliveryFailed === true),
      );
    return useChatStore.subscribe(() => {
      if (ended()) pendingSend.observed();
    });
  }, [chatId, pendingLocalId]);

  function sendNow({
    target,
    text,
    files,
    pending,
    hookResults = [],
    draftAtSend,
    check,
    flags,
    awaitRunning,
  }: SendOne): void {
    const sentKeys = pending.map((a) => a.key);
    att.hide(sentKeys);
    const localId = sendMessage(target, text, files, {
      ...(check ? { hold: true } : {}),
      ...(flags.afterTurn ? { afterTurn: true } : {}),
      ...(flags.interrupt ? { interrupt: true } : {}),
    });
    if (flags.dictated) markDictatedSend(localId);
    if (awaitRunning) pendingSend.request(localId);
    // The first message is when a reply you might not be watching for becomes
    // possible: ask for notifications now (once per session).
    void enablePushNotifications().catch((e: Error) =>
      console.error('push registration:', e.message),
    );
    const now = d.draftRef.current;
    if (draftAtSend === undefined || now === draftAtSend) d.updateDraft('');
    // Typed on after what was sent: the sent part goes, the rest stays. Edited
    // somewhere inside it, there is no telling what is left, so it all stays.
    else if (now.startsWith(draftAtSend)) d.updateDraft(now.slice(draftAtSend.length).trimStart());
    const settle = (results: HookRunResult[]): void => {
      const notes = adviseNotes(results);
      if (notes.length > 0) {
        useChatStore.getState().patchLocalMessage(target, localId, { hookAdvise: notes });
      }
      if (pending.length === 0) return;
      // Bookkeeping only: the ids just sent belong to the message now. A file
      // attached since stays; one still uploading is released when its upload lands.
      const removed = att.detach(sentKeys);
      const ready = removed.filter((a) => a.status === 'uploaded').map((a) => a.key);
      // A new-chat draft is discarded wholesale once it spawns.
      if (sendTarget === undefined && ready.length > 0) {
        api.detachAttachments(target, ready).catch((err: Error) => {
          console.error('draft attachment release:', err.message);
        });
      }
      att.unhide(sentKeys);
    };
    if (!check) {
      settle(hookResults);
      return;
    }
    void check.then((res) => {
      setHookChecking(false);
      if (res.decision === 'block') {
        cancelHeld(target, localId);
        att.unhide(sentKeys);
        const typed = d.draftRef.current;
        d.updateDraft(typed.length === 0 ? text : `${text}\n${typed}`);
        setHookBlock({
          text,
          pending,
          results: res.results,
          draftAtSend: draftAtSend ?? text,
          flags,
        });
        return;
      }
      settle(res.results);
      releaseHeld(target, localId);
    });
  }

  /** The send proper, past the hook check. */
  function deliver(
    text: string,
    pending: PendingAttachment[],
    hookResults: HookRunResult[],
    draftAtSend: string,
    flags: SendFlags,
    check?: Promise<HookCheckResponse>,
  ): void {
    const files = pending.map((a) =>
      toOutgoingFile(a, a.status === 'uploading' ? att.waitForOwnUpload(a) : undefined),
    );
    sendNow({
      target: chatId,
      text,
      files,
      pending,
      hookResults,
      draftAtSend,
      check,
      flags,
      // A send with an attachment gets its own feedback from the message's Uploading status.
      awaitRunning: !running && pending.length === 0,
    });
  }

  /** The new chat's first send: create the chat, move its draft attachments over, then send into it. */
  function sendIntoNewChat(
    text: string,
    pending: PendingAttachment[],
    draftAtSend: string,
    flags: SendFlags,
  ): void {
    setResolving(true);
    void (async () => {
      let target: string | null = null;
      try {
        target = await sendTarget!();
      } catch (e) {
        useUiStore
          .getState()
          .pushError(errorCopy.title('chatNotCreated'), { detail: (e as Error).message });
      } finally {
        setResolving(false);
      }
      if (target === null) return;
      const created = target;
      let promotedById = new Map<string, AttachmentRef>();
      try {
        const { refs } = await api.promoteNewChatDraftAttachments(chatId, created);
        promotedById = new Map(refs.map((r) => [r.id, r]));
      } catch (e) {
        useUiStore
          .getState()
          .pushError(errorCopy.failed('upload'), { detail: (e as Error).message });
      }
      const files = pending.map((a) => {
        const promoted = promotedById.get(a.key);
        if (promoted) return { ...toOutgoingFile(a), ref: promoted };
        if (a.status !== 'uploading') return toOutgoingFile(a);
        // Still uploading to the draft: wait, then promote just this one.
        const refPromise = waitForAttachmentUpload(chatId, a.key).then(async (settled) => {
          if (settled?.status !== 'uploaded')
            throw new Error(`attachment upload failed: ${a.name}`);
          const { refs } = await api.promoteNewChatDraftAttachments(chatId, created);
          const match = refs.find((r) => r.id === settled.key);
          if (!match) throw new Error(`attachment upload failed: ${a.name}`);
          return match;
        });
        refPromise.catch(() => {});
        return toOutgoingFile(a, refPromise);
      });
      sendNow({ target: created, text, files, pending, draftAtSend, flags });
      onSent?.(created);
    })();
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
      sendIntoNewChat(text, pending, draftAtSend, flags);
      return;
    }
    if (hookChecking) return;
    // No link guard: a send into an existing chat while the link is down is
    // queued and flushed on reconnect (spec/12).
    const command = runSlashCommand(text, {
      chatId,
      hostId: row?.hostId ?? null,
      goal: row?.goal ?? null,
      reminder: row?.reminder ?? null,
      reminderEvery: row?.reminderEvery ?? null,
      setGoal: (g) => useChatStore.getState().setGoal(chatId, g),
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
    // `/goal <text>` sets the goal and sends the text as the turn.
    setHookChecking(true);
    deliver(
      command.text,
      pending,
      [],
      draftAtSend,
      flags,
      checkHooks(chatId, command.text, pending),
    );
  }

  // Send while dictating ends the dictation and sends it with anything typed.
  const submit = (): void => {
    if (micState !== 'idle') requestDictationSend();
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
  const outage = accountsOutage(
    (hostAccounts ?? []).filter((a) => !('kind' in a && a.kind === 'apiKey')),
    Date.now(),
  );
  // Ticks only while out of credit, so Send comes back by itself once the pool refills.
  useNow(outage !== null);

  const nothingToSend = d.draft.trim().length === 0 && att.all.length === 0;
  const sendDisabled =
    !edit && (resolving || hookChecking || (nothingToSend && micState === 'idle'));
  const busy = resolving || pendingSend.pending || hookChecking;

  return {
    sendDraft,
    submit,
    busy,
    linkDown,
    linkReason,
    /** Greyed out, as opposed to held busy while something is under way. */
    looksInactive: sendDisabled && !busy,
    sendDisabled,
    resolving,
    hookBlock,
    hookResolved: (): void => setHookBlock(null),
    sendAnyway(): void {
      const b = hookBlock;
      setHookBlock(null);
      if (b) deliver(b.text, b.pending, b.results, b.draftAtSend, b.flags);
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
        useUiStore.getState().pushError(errorCopy.failed('send'), { detail: (e as Error).message });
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
        useUiStore
          .getState()
          .pushError(errorCopy.failed('add task'), { detail: (e as Error).message });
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
      pendingSend.clear();
      getWs().send({ type: 'chat.stop_request', chatId });
    },
    sendLabel: (): string =>
      sendLabel(row?.chatStatus, d.draft.trim().length > 0) ??
      (outage !== null
        ? 'Send message (queued until usage resets)'
        : hookChecking
          ? 'Checking…'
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
