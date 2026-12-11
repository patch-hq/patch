import React from 'react';
import {
  errorCopy,
  modelHasCapability,
  sendLabel,
  stopOffered,
  type AttachmentRef,
} from '@patch/wire';
import type { HookCheckResponse, HookRunResult } from '@patch/wire/hooks';
import { api } from '../../api/rest';
import { getWs } from '../../api/ws';
import { markDictatedSend } from '../../lib/dictatedSends';
import { adviseNotes, checkHooks } from '../../lib/hookCheck';
import { enablePushNotifications } from '../../lib/push';
import { cancelHeld, releaseHeld, sendMessage, type OutgoingFile } from '../../lib/sendQueue';
import { runSlashCommand } from '../../lib/slashCommands';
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

/** How long a send holds the busy styling waiting for the host to confirm the turn as running. */
export const PENDING_SEND_TIMEOUT_MS = 5000;

/** A send the hooks blocked, parked until the user picks Use suggestion / Edit / Send anyway. */
interface HookBlock {
  text: string;
  pending: PendingAttachment[];
  results: HookRunResult[];
  draftAtSend: string;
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
  dictated?: boolean;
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
  // A send clears the draft at once, but the host confirming the turn as
  // running (what lets Stop take over) arrives a moment later: without this the
  // gap reads as a dead Send button. Bounded, so a send that never gets a
  // running back (an offline queue) still settles.
  const [pendingSend, setPendingSend] = React.useState(false);
  const [hookChecking, setHookChecking] = React.useState(false);
  const [hookBlock, setHookBlock] = React.useState<HookBlock | null>(null);
  const pendingSendTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPendingSendTimeout = (): void => {
    if (pendingSendTimeoutRef.current !== null) {
      clearTimeout(pendingSendTimeoutRef.current);
      pendingSendTimeoutRef.current = null;
    }
  };
  React.useEffect(() => () => clearPendingSendTimeout(), []);
  React.useEffect(() => {
    if (running) {
      clearPendingSendTimeout();
      setPendingSend(false);
    }
  }, [running]);

  function sendNow({
    target,
    text,
    files,
    pending,
    hookResults = [],
    draftAtSend,
    check,
    dictated,
  }: SendOne): void {
    const sentKeys = pending.map((a) => a.key);
    att.hide(sentKeys);
    const localId = sendMessage(target, text, files, check ? { hold: true } : {});
    if (dictated) markDictatedSend(localId);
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
        setHookBlock({ text, pending, results: res.results, draftAtSend: draftAtSend ?? text });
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
    check?: Promise<HookCheckResponse>,
    dictated?: boolean,
  ): void {
    if (!running && pending.length === 0) {
      clearPendingSendTimeout();
      setPendingSend(true);
      pendingSendTimeoutRef.current = setTimeout(
        () => setPendingSend(false),
        PENDING_SEND_TIMEOUT_MS,
      );
    }
    const files = pending.map((a) =>
      toOutgoingFile(a, a.status === 'uploading' ? att.waitForOwnUpload(a) : undefined),
    );
    sendNow({ target: chatId, text, files, pending, hookResults, draftAtSend, check, dictated });
  }

  /** The new chat's first send: create the chat, move its draft attachments over, then send into it. */
  function sendIntoNewChat(
    text: string,
    pending: PendingAttachment[],
    draftAtSend: string,
    dictated: boolean | undefined,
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
      sendNow({ target: created, text, files, pending, draftAtSend, dictated });
      onSent?.(created);
    })();
  }

  function sendDraft(opts: { dictated?: boolean } = {}): void {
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
      sendIntoNewChat(text, pending, draftAtSend, opts.dictated);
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
      checkHooks(chatId, command.text, pending),
      opts.dictated,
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
  const [usageNow, setUsageNow] = React.useState(() => Date.now());
  const outage = accountsOutage(
    (hostAccounts ?? []).filter((a) => !('kind' in a && a.kind === 'apiKey')),
    usageNow,
  );
  const outageResetsAt = outage?.resetsAt;
  React.useEffect(() => {
    if (outageResetsAt === undefined) return;
    const id = setTimeout(
      () => setUsageNow(Date.now()),
      Math.max(0, outageResetsAt - Date.now()) + 1000,
    );
    return () => clearTimeout(id);
  }, [outageResetsAt]);

  const nothingToSend = d.draft.trim().length === 0 && att.all.length === 0;
  const sendDisabled =
    !edit && (resolving || hookChecking || (nothingToSend && micState === 'idle'));
  const busy = resolving || pendingSend || hookChecking;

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
      if (b) deliver(b.text, b.pending, b.results, b.draftAtSend);
    },
    /** Stop replaces Send while a turn runs and there is nothing to send. */
    showStop:
      !edit &&
      modelHasCapability(row?.model, 'interrupt') &&
      (stopOffered(row?.chatStatus) || pendingSend) &&
      !resolving &&
      nothingToSend &&
      micState === 'idle',
    stop(): void {
      clearPendingSendTimeout();
      setPendingSend(false);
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
            : pendingSend
              ? 'Sending…'
              : linkDown || daemon !== 'online'
                ? 'Send message (queued until the agent reconnects)'
                : running
                  ? 'Send message (queued after the current turn)'
                  : 'Send message'),
  };
}

export type SendPipeline = ReturnType<typeof useSendPipeline>;
