// Send (spec/15 § Composer → Attachments): the composer's whole part in sending
// is to build the turn and hand it to the outbox, which stores it, uploads its
// files and delivers it in order (lib/outbox.ts). The turn is in the transcript
// from the moment it is stored; a pre-send hook check holds it there until it
// passes (lib/hookGate.ts).

import React from 'react';
import type { OutboxFile } from '@patch/outbox';
import type { HookRunResult } from '@patch/wire/hooks';
import { errorCopy } from '@patch/wire';
import { api } from '../../api/rest';
import { markDictatedSend } from '../../lib/dictatedSends';
import { checkHeld } from '../../lib/hookGate';
import { outbox, sendMessage } from '../../lib/outbox';
import { enablePushNotifications } from '../../lib/push';
import { runSlashCommand } from '../../lib/slashCommands';
import { useChatStore } from '../../stores/chatStore';
import {
  useComposerAttachmentStore,
  type PendingAttachment,
} from '../../stores/composerAttachmentStore';
import type { ChatRow } from '../../stores/types';
import { useUiStore } from '../../stores/uiStore';

export interface HookBlock {
  text: string;
  files: OutboxFile[];
  results: HookRunResult[];
}

export interface SendParams {
  /** The chat, or for the new-chat screen the draft's own id. */
  chatId: string;
  isNewChatDraft: boolean;
  /** New-chat screen: the chat this draft becomes (created once), or null after saying why it could not be. */
  sendTarget?(): Promise<string | null>;
  onSent?(chatId: string): void;
  row: ChatRow | undefined;
  edit: { onSave(text: string): void } | undefined;
  attachments: PendingAttachment[];
  draftRef: React.MutableRefObject<string>;
  updateDraft(next: string): void;
  addAttachments(
    files: { uri: string; name: string; mimeType: string; width?: number; height?: number }[],
  ): void;
  chooseModel(modelId: string): void;
  dictatedSendRef: React.MutableRefObject<boolean>;
}

export function useComposerSend(p: SendParams) {
  const [hookBlock, setHookBlock] = React.useState<HookBlock | null>(null);
  // One press at a time: a new chat's first send waits on the chat being created.
  const sending = React.useRef(false);

  const toFile = (a: PendingAttachment): OutboxFile => ({
    key: a.key,
    name: a.name,
    mimeType: a.mimeType,
    kind: a.kind,
    ...(a.uri ? { source: a.uri } : {}),
    ...(a.url ? { url: a.url } : {}),
    ...(a.width !== undefined ? { width: a.width } : {}),
    ...(a.height !== undefined ? { height: a.height } : {}),
    // On a new chat's draft the files move to the chat first (the outbox promotes them).
    ...(a.status === 'uploaded' && !p.isNewChatDraft
      ? { ref: { id: a.key, name: a.name, mimeType: a.mimeType, kind: a.kind } }
      : {}),
  });

  /** The sent text leaves the box; anything typed on after it stays as the next message. */
  const clearSent = (draftAtSend: string): void => {
    const now = p.draftRef.current;
    if (now === draftAtSend) p.updateDraft('');
    else if (now.startsWith(draftAtSend)) p.updateDraft(now.slice(draftAtSend.length).trimStart());
  };

  /** Hand one turn to the outbox; the files and the draft belong to it from here. */
  const sendTurn = async (
    target: string,
    text: string,
    pending: PendingAttachment[],
    draftAtSend: string,
    checkHooks: boolean,
  ): Promise<boolean> => {
    const dictated = p.dictatedSendRef.current;
    const files = pending.map(toFile);
    const localId = await sendMessage(target, text, files, {
      held: checkHooks,
      ...(p.isNewChatDraft ? { draftId: p.chatId } : {}),
    });
    if (localId === null) return false;
    if (dictated) markDictatedSend(localId);
    void enablePushNotifications().catch((e: Error) =>
      console.error('push registration:', e.message),
    );
    clearSent(draftAtSend);
    if (pending.length > 0) {
      const removed = useComposerAttachmentStore.getState().detach(
        p.chatId,
        pending.map((a) => a.key),
      );
      // A new chat's draft is discarded wholesale once it spawns.
      const ready = removed.filter((a) => a.status === 'uploaded').map((a) => a.key);
      if (!p.isNewChatDraft && ready.length > 0) {
        api.detachAttachments(target, ready).catch((err: Error) => {
          console.error('draft attachment release:', err.message);
        });
      }
    }
    if (checkHooks) {
      void checkHeld(target, localId, (results) => {
        outbox.discard(target, localId);
        // The draft goes back as it was, with whatever was typed since after it.
        const typed = p.draftRef.current;
        p.updateDraft(typed.length === 0 ? text : `${text}\n${typed}`);
        setHookBlock({ text, files, results });
      });
    }
    return true;
  };

  const sendDraft = (): void => {
    if (sending.current) return;
    if (p.edit) {
      p.edit.onSave(p.draftRef.current.trim());
      return;
    }
    const draftAtSend = p.draftRef.current;
    const text = draftAtSend.trim();
    if (!text && p.attachments.length === 0) return;
    sending.current = true;
    void (async () => {
      try {
        if (p.sendTarget) {
          let target: string | null = null;
          try {
            target = await p.sendTarget();
          } catch (e) {
            useUiStore
              .getState()
              .pushError(errorCopy.title('chatNotCreated'), { detail: (e as Error).message });
          }
          if (
            target !== null &&
            (await sendTurn(target, text, p.attachments, draftAtSend, false))
          ) {
            p.onSent?.(target);
          }
          return;
        }
        const command = runSlashCommand(text, {
          chatId: p.chatId,
          hostId: p.row?.hostId ?? null,
          goal: p.row?.goal ?? null,
          reminder: p.row?.reminder ?? null,
          reminderEvery: p.row?.reminderEvery ?? null,
          setGoal: (g) => useChatStore.getState().setGoal(p.chatId, g),
          setReminder: (r, every) => useChatStore.getState().setReminder(p.chatId, r, every),
          clearTimeline: () => useChatStore.getState().clearTimeline(p.chatId),
          chooseModel: p.chooseModel,
          pushError: (t, o) => useUiStore.getState().pushError(t, o),
          api,
        });
        if (command.handled) {
          p.updateDraft('');
          return;
        }
        await sendTurn(p.chatId, command.text, p.attachments, draftAtSend, true);
      } finally {
        sending.current = false;
      }
    })();
  };

  /** The files of a blocked turn come back to the composer to be edited with it. */
  const reattach = (b: HookBlock): void => {
    setHookBlock(null);
    p.addAttachments(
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
  };

  /** Send a turn a hook blocked, as the user chose to. */
  const sendAnyway = (b: HookBlock): void => {
    setHookBlock(null);
    clearSent(b.text);
    void sendMessage(p.chatId, b.text, b.files);
  };

  return { hookBlock, setHookBlock, sendDraft, sendAnyway, reattach };
}
