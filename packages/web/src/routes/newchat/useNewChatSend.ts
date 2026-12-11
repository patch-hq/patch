import { useEffect, useRef, useState } from 'react';
import { errorCopy } from '@patch/wire';
import { api, ApiError } from '../../api/rest.js';
import type { PatchWs } from '../../api/ws.js';
import type { SendOptions } from '../../components/composer/useSendPipeline.js';
import { saveLastNewChat } from '../../lib/lastNewChat';
import { startMeeting } from '../../lib/meetingControl.js';
import { openRef, promoteTab } from '../../lib/open.js';
import { sendMessage } from '../../lib/sendQueue.js';
import { markUnsentNewChat } from '../../lib/unsentNewChat.js';
import { startCall } from '../../lib/voiceController.js';
import { deriveChatTitle } from '../../lib/chatTitle.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useComposerDraftStore } from '../../stores/composerDraftStore.js';
import { useDraftStore } from '../../stores/draftStore.js';
import { adoptNewChatDictation } from '../../stores/dictationSessionStore.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useMeetingStore } from '../../stores/meetingStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { sendTaskOp, useTasksStore } from '../../stores/tasksStore.js';
import { useChosenTask } from './useChosenTask.js';
import {
  failureOf,
  findSpawnRejection,
  humanToast,
  waitForSpawnRejection,
} from './spawnRejection.js';
import type { FolderChoice } from './useFolderChoice.js';
import type { ModelChoice } from './useModelChoice.js';

interface NewChatSendInput {
  draftId: string;
  /** The tab this screen fills: the first send turns it into the chat's tab, in place. */
  tabId: string;
  ws: PatchWs | null;
  choice: FolderChoice;
  modelChoice: ModelChoice;
  continuedFrom: string | undefined;
  /** Send needs a folder: show the picker rather than fail, seeded with a typed path the host lacks. */
  askForFolder: (seed?: string) => void;
}

/**
 * Turning the draft into a chat: create it in the chosen folder, hand it the
 * first message, and open it in this tab. Each entry point (send, call, meeting,
 * the header's editor) creates the chat first, because nothing else needs a chat
 * id until it exists.
 */
export function useNewChatSend({
  draftId,
  tabId,
  ws,
  choice,
  modelChoice,
  continuedFrom,
  askForFolder,
}: NewChatSendInput) {
  const { folder, folderOnOtherHost, folderOptions, pickerHostId } = choice;
  const { model, preferredAccountId } = modelChoice;
  const ensureChat = useChatStore((s) => s.ensureChat);
  const removeDraft = useDraftStore((s) => s.remove);
  const pushError = useUiStore((s) => s.pushError);
  const chosenTask = useChosenTask(draftId);
  const [submitting, setSubmitting] = useState(false);
  // The first message, shown while the chat it opens is being created.
  const [pendingFirst, setPendingFirst] = useState<string | null>(null);
  // Caches the chat made for THIS session so a retry (say, after an attachment
  // upload failed) reuses it instead of spawning a second one.
  const createdChatId = useRef<string | null>(null);
  // Why the last create request was refused, for the failed draft handleSend leaves behind.
  const lastCreateFailure = useRef<{ sentence: string; detail?: string } | null>(null);

  // A call's toast asked for a meeting: start it in the chat this screen
  // creates. Waits for a folder (the MRU can resolve a tick late).
  const newChatMeetingRequested = useMeetingStore((s) => s.newChatMeetingRequested);
  useEffect(() => {
    if (!newChatMeetingRequested || !folder.trim()) return;
    useMeetingStore.getState().requestNewChatMeeting(false);
    void createThenRun((id) => void startMeeting(id));
  }, [newChatMeetingRequested, folder]);

  async function createChatInFolder(): Promise<string | null> {
    lastCreateFailure.current = null;
    const trimmed = folder.trim();
    if (!trimmed) {
      // Not an error: ask for the folder, keeping what was typed for when one is picked.
      askForFolder();
      return null;
    }
    if (folderOnOtherHost) {
      pushError(errorCopy.title('folderNotFound'), { detail: 'It’s on another host' });
      return null;
    }
    if (submitting) return null;
    setSubmitting(true);
    try {
      // A typed path the host does not have must not go out: the send would
      // only fail. Ask the host, and if it is missing, open the picker where
      // "Create" is offered.
      if (pickerHostId !== null && !folderOptions.includes(trimmed)) {
        try {
          await api.browseFolders(pickerHostId, trimmed);
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) {
            askForFolder(trimmed);
            pushError(errorCopy.title('folderNotFound'), {
              detail: `${trimmed} — create it from the folder picker`,
            });
            setSubmitting(false);
            return null;
          }
          throw err;
        }
      }
      if (pickerHostId === null) {
        pushError(errorCopy.title('chooseHost'));
        setSubmitting(false);
        return null;
      }
      // `model` rides ONLY when the user named one. Omitted, the host resolves
      // it from its own last-used value and records this chat's model as the
      // new one (spec/04 § Spawn). Sending the surface's idea of a default
      // instead is what overwrote a host's last-used model on every spawn.
      const res = (await api.createChat({
        hostId: pickerHostId,
        folder: trimmed,
        ...(model === null ? {} : { model }),
        ...(preferredAccountId !== null ? { preferredAccountId } : {}),
        ...(continuedFrom !== undefined ? { continuedFrom } : {}),
      })) as { chatId: string };
      // Created before anything is sent into it: if the user leaves it
      // empty, it goes (spec/14 § New chat drafts).
      markUnsentNewChat(res.chatId);
      // Started from a task (spec/14 § Tasks view): file the new chat in it.
      if (chosenTask !== undefined) {
        sendTaskOp({ kind: 'chat.assign', chatId: res.chatId, taskId: chosenTask.id });
        useTasksStore.getState().setDraftTask(draftId, null);
      }
      saveLastNewChat({ hostId: pickerHostId, folder: trimmed, model });
      return res.chatId;
    } catch (err) {
      let code: string;
      let msg: string;
      if (err instanceof ApiError) {
        const body = err.body as {
          message?: string;
          error?: string;
          retractChatId?: string;
        } | null;
        code = body?.error ?? err.message;
        msg = body?.message ?? '';
        // The refusal names the chatId the host's `chat.error` was fanned out
        // under (server: POST /api/chats). That frame reached this surface over
        // the WS a moment ago and seeded a row for a chat that does not exist —
        // the ghost "New chat" rows a run of failed spawns used to leave in the
        // sidebar. Retract it, which also tombstones the id so the same frame
        // arriving late (the two race — different connections) can't re-seed it.
        if (body?.retractChatId) useChatStore.getState().retractChat(body.retractChatId);
      } else {
        code = '';
        msg = (err as Error).message;
      }
      // Surfaced as one error toast (spec/12 — the 400 folder_not_found must
      // not fail silently, and must not be said twice either), humanised down
      // to one sentence with the code kept in the toast's Details.
      const human = errorCopy.fromCode({ code, message: msg }, 'spawn');
      pushError(human.title, humanToast(human));
      lastCreateFailure.current = {
        sentence: human.title.text,
        ...(human.detail ? { detail: human.detail } : {}),
      };
      setSubmitting(false);
      return null;
    }
  }

  // Resolve the real chatId for the composer's attachment upload path: create
  // the chat (or reuse the one already created this session) BEFORE any upload,
  // so a first message WITH attachments no longer hits "chat not found: new"
  // (spec/14 § New chat). Returns null on a creation error (surfaced already).
  async function resolveNewChatId(): Promise<string | null> {
    if (createdChatId.current) return createdChatId.current;
    const id = await createChatInFolder();
    if (id) createdChatId.current = id;
    return id;
  }

  // The draft became a real chat: drop it, and send a dictation still running
  // into it to the created chat's input (spec/07 § When the input is off screen).
  function consumeDraftInto(chatId: string): void {
    const name = useChatStore.getState().chats[chatId]?.name;
    adoptNewChatDictation(draftId, chatId, name === undefined ? 'New chat' : deriveChatTitle(name));
    removeDraft(draftId);
  }

  // A refused first send stays as a failed draft — the message, why it failed,
  // and a resend — rather than vanishing (spec/04 § Spawn). The toast
  // announces the failure once; the failed chat is where it stays.
  function keepAsFailed(
    message: string,
    human: { sentence: string; detail?: string } | null = lastCreateFailure.current,
  ): void {
    if (!human) return;
    useDraftStore.getState().markFailed(draftId, message, {
      sentence: human.sentence,
      ...(human.detail ? { detail: human.detail } : {}),
    });
  }

  async function resendFailed(): Promise<void> {
    const text = useDraftStore.getState().drafts[draftId]?.text ?? '';
    if (!text.trim()) return;
    useDraftStore.getState().clearFailure(draftId);
    await handleSend(text);
  }

  async function handleSend(
    message: string,
    { files, chatId: presetChatId }: SendOptions = {},
  ): Promise<boolean> {
    // `presetChatId` is set when the composer already created the chat (the
    // attachment path — its uploads need a real chat). Otherwise create it now
    // (text-only first message), reusing any chat already spun up this session.
    // The composer clears the moment the user sends, but the chat — and so the
    // transcript the message belongs in — only exists once the create request
    // returns. Show the message here meanwhile, so it is never nowhere: that
    // round trip was a blank frame (and on a slow link, a blank second).
    // Committed in the same render as the composer's clear.
    if (!presetChatId && !createdChatId.current) setPendingFirst(message);
    const chatId = presetChatId ?? createdChatId.current ?? (await createChatInFolder());
    if (!chatId) {
      setPendingFirst(null);
      keepAsFailed(message);
      return false; // composer restores the typed first message
    }
    createdChatId.current = chatId;

    // A spawn rejection that has ALREADY landed (e.g. the host's chat.error
    // raced ahead of, or alongside, the 202 while we awaited the create request
    // above) — checked synchronously so a doomed spawn is caught before it is
    // ever rendered, not after an optimistic message has already appeared.
    const immediateRejection = findSpawnRejection(chatId);
    if (immediateRejection !== null) {
      // Clean up any partial chatStore state seeded by applyEvent for this id.
      useChatStore.getState().removeChat(chatId);
      createdChatId.current = null;
      setPendingFirst(null);
      const human = errorCopy.fromCode(immediateRejection, 'spawn');
      keepAsFailed(message, failureOf(human));
      pushError(human.title, humanToast(human));
      setSubmitting(false);
      return false; // composer restores the typed first message
    }

    // Optimistically render the user's OWN first message, and switch to the new
    // chat, IMMEDIATELY — before waiting on any WS-level spawn confirmation
    // (see waitForSpawnRejection's comment for why that used to sit here and
    // caused a blank frame). The host streams back only the assistant reply
    // (never a live echo of the seq-0 user turn), so without this the
    // freshly-created transcript would open showing only the ASSISTANT bubble
    // (spec/14). Reconciled to its persisted seq-0 echo on the next replay via
    // the matching localId. Starts delivery-pending — or, with attachments,
    // uploading: the chat opens with the message pending while they upload
    // (spec/14 § Attachments, spec/15 § Composer → Attachments), and it is sent
    // once they have landed. Tracked to completion (spec/12): held pending,
    // redelivered on a flap/restart, surfaced as "tap to retry" if it stays
    // unacked. A missing socket (null in some tests) simply keeps it pending
    // for reconnect.
    sendMessage(chatId, message, files ?? [], {
      folder: folder.trim(),
      ...(ws ? { send: (e) => ws.send(e) } : {}),
    });
    consumeDraftInto(chatId); // the draft is now a real chat — consume it
    promoteTab(tabId, { kind: 'chat', chatId });

    // Guard against a LATE spawn rejection that slips past the server's
    // synchronous-error window: the host can still refuse the chat (e.g.
    // no_model_catalogue) after we've already shown it. Unwind rather than
    // leaving a dead chat behind. Fire-and-forget: the user is already looking
    // at their message and must not be blocked on this.
    void waitForSpawnRejection(chatId).then((spawnErr) => {
      if (spawnErr === null) return;
      useChatStore.getState().removeChat(chatId);
      if (createdChatId.current === chatId) createdChatId.current = null;
      const human = errorCopy.fromCode(spawnErr, 'spawn');
      // The draft went with the send: bring the message back as a failed one
      // and move the user onto it, off the chat that no longer exists.
      const failedId = useDraftStore.getState().create(folder.trim());
      useDraftStore.getState().update(failedId, {
        ...(pickerHostId ? { hostId: pickerHostId } : {}),
        ...(model !== null ? { model } : {}),
      });
      useDraftStore.getState().markFailed(failedId, message, failureOf(human));
      // The chat is gone: close its tabs and put the failed draft where it was.
      useLayoutStore.getState().closeWhere((r) => r.kind === 'chat' && r.chatId === chatId);
      openRef({ kind: 'newChat', draft: failedId });
      pushError(human.title, humanToast(human));
    });

    return true;
  }

  // Call on a NOT-YET-SPAWNED chat: same shape as a voice note starting a chat —
  // create it, wait until its host has it, open it, then bind the call to the
  // real chatId. Starting the call without opening the chat left an off-screen
  // chat for the empty-chat sweep to delete and the audio session to hit
  // "chat not found".
  async function handleStartCall(): Promise<void> {
    if (!folder.trim()) {
      askForFolder();
      return;
    }
    const chatId = await resolveNewChatId();
    if (!chatId) return; // creation error already surfaced
    const spawnErr = await waitForSpawnRejection(chatId);
    if (spawnErr !== null) {
      useChatStore.getState().removeChat(chatId);
      const human = errorCopy.fromCode(spawnErr, 'spawn');
      pushError(human.title, humanToast(human));
      setSubmitting(false);
      return;
    }
    ensureChat(chatId, folder.trim());
    const typed = useDraftStore.getState().drafts[draftId]?.text ?? '';
    useComposerDraftStore.getState().setDraft(chatId, typed);
    consumeDraftInto(chatId);
    promoteTab(tabId, { kind: 'chat', chatId });
    void startCall(chatId);
  }

  // Header actions on a NOT-YET-SPAWNED chat (Call / Files / Open editor):
  // there's no chatId or host session until the chat exists, so each button
  // CREATES the chat in the chosen folder first, navigates into it, then runs
  // its action against the real chatId. No folder chosen yet → open the picker
  // instead of failing (spec/14 § Sidebar §8 — folder is required to spawn).
  async function createThenRun(run: (chatId: string) => void): Promise<void> {
    if (!folder.trim()) {
      askForFolder();
      return;
    }
    const chatId = await resolveNewChatId();
    if (!chatId) return; // creation error already surfaced
    // Same guard as handleStartCall: without it, `run`
    // can open a host session (e.g. the Editor tab's audio/dictation path)
    // against a chatId the host hasn't registered yet, which 404s as
    // "chat not found" (session_not_found) even though the chat looks open.
    const spawnErr = await waitForSpawnRejection(chatId);
    if (spawnErr !== null) {
      useChatStore.getState().removeChat(chatId);
      const human = errorCopy.fromCode(spawnErr, 'spawn');
      pushError(human.title, humanToast(human));
      setSubmitting(false);
      return;
    }
    ensureChat(chatId, folder.trim());
    // Whatever was typed here carries into the new chat's composer rather than
    // going with the draft.
    const typed = useDraftStore.getState().drafts[draftId]?.text ?? '';
    useComposerDraftStore.getState().setDraft(chatId, typed);
    consumeDraftInto(chatId); // the draft is now a real chat — consume it
    promoteTab(tabId, { kind: 'chat', chatId });
    run(chatId);
  }

  return {
    submitting,
    pendingFirst,
    resolveNewChatId,
    handleSend,
    handleStartCall,
    createThenRun,
    resendFailed,
  };
}
