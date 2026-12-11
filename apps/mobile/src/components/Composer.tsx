// Chat-detail composer: multi-line text input + attach + mic + send.
//
// Sending is the outbox's job (lib/outbox.ts): Send builds the turn and hands it
// over, and the turn is in the transcript from then on — uploading, held for a
// hook check, sending, or failed — so it survives this composer unmounting.
// Parts of the composer live in ./composer: the send, dictation, attachment,
// skill-menu and agent-setting hooks, and the field, chips, action row and menus.
//
// The mic DICTATES into this composer's own text input (spec/07 § "Dictation
// into the composer"); the words land in the draft, editable, and are NEVER
// auto-sent. A voice NOTE (chat-row long-press, Voice tab) is a different path
// (lib/voiceNote.ts). Starting a voice CALL is the phone icon in the header.
//
// Attachments (spec/15 § Composer — "Attachments (images + files)"): a + menu —
// camera, photo library, any file, sketch. Paste is the input's own: an image
// on the clipboard is attached like a picked one (lib/nativePaste.ts). Images
// are downscaled before upload (longest edge ~1568px, JPEG).
//
// The action row (spec/15 § Composer): [permission mode][model][effort][account]
// … [context ring][Send | Stop]. While a turn runs an EMPTY composer's Send
// becomes Stop; typing brings Send back and that send is QUEUED by the host
// behind the running turn.
//
// Send is enabled whether it is the host or the link that is down: the message
// is stored and delivered on reconnect (spec/12 § Host-offline UX). Attach and
// the mic gate on the host — they have nothing to queue into.

import React from 'react';
import { Keyboard, View } from 'react-native';
import {
  type EffortLevel,
  type PermissionMode,
  modelHasCapability,
  stopOffered,
} from '@patch/wire';
import { type TextInputInstance } from 'react-native';
import { useExperimental } from '../stores/settingsStore';
import { splitQuotes, joinQuotes } from '../lib/composerQuotes';
import { getComposerDraft, setComposerDraft, useComposerDraftStore } from '../lib/composerDraft';
import { useNewChatDraftStore } from '../stores/newChatDraftStore';
import { space, useTheme } from '../lib/theme';
import { getWs } from '../api/ws';
import { useChatStore } from '../stores/chatStore';
import { chipEndingAt } from '../lib/skillAutocomplete';
import { extractLongPaste } from '../lib/longPaste';
import type { startDictation } from '../lib/dictation';
import type { startDictationMode } from '../lib/dictationMode';
import { HookBlockSheet } from './HookBlockSheet';
import { isRunning } from '../stores/types';
import { AttachmentChips } from './composer/AttachmentChips';
import { ComposerActionRow } from './composer/ComposerActionRow';
import { ComposerField } from './composer/ComposerField';
import { ComposerMenus } from './composer/ComposerMenus';
import { DictationStatus } from './composer/DictationStatus';
import { QuoteCards, SuggestionMenus } from './composer/SuggestionMenus';
import { useAgentControls } from './composer/useAgentControls';
import { useComposerAttachments } from './composer/useComposerAttachments';
import { useComposerDictation } from './composer/useComposerDictation';
import { useComposerMenus } from './composer/useComposerMenus';
import { useHostGate } from './composer/useHostGate';
import { useComposerSend } from './composer/useComposerSend';

export { MODEL_CONFIRM_TIMEOUT_MS, permissionModeIcon } from './composer/useAgentControls';

interface Props {
  chatId: string;
  /** Put the cursor in the input on mount. Defaults on for the new-chat draft (sendTarget), off for an existing chat. */
  autoFocus?: boolean;
  /** The chat's folder — sources the skill autocomplete (`/` menu). */
  folder?: string;
  /** Test seam: inject a dictation-session factory in place of `lib/dictation`. */
  dictationFactory?: typeof startDictation;
  /** Test seam: inject a dictation-mode (long-press → Keep dictating) session factory. */
  dictationModeFactory?: typeof startDictationMode;
  /**
   * The new-chat screen's composer (spec/15 § New chat flow): `chatId` is then
   * only the draft key, and the chat to send into is resolved on send — the
   * screen creates it (or hands back the one it already created). `null` means
   * it could not, and the screen has already said why: the text and the
   * attachments stay put for a retry.
   */
  sendTarget?(): Promise<string | null>;
  /**
   * New-chat screen only: the standing settings the chat will start with.
   * There is no chat row to read them from or send changes to, so the screen
   * owns them and the composer's permissions, model, effort and account
   * controls read and write these instead — the same controls as in a chat.
   */
  setup?: NewChatSetup;
  /**
   * New-chat screen only: bump to send what the composer holds, as if send had
   * been pressed — the resend on a failed new chat. Starts at 0, which sends
   * nothing.
   */
  sendRequest?: number;
  /**
   * Chat id the live dictation preview binds to when `chatId` is only a draft
   * key (new-chat screen): `draftDictationChatId(hostId)`. `null`: no host yet.
   */
  dictationChatId?: string | null;
  /** A send into `chatId` went out (echoed; delivery follows its uploads). */
  onSent?(chatId: string): void;
  /**
   * Edit mode (spec/15 § Editing a queued message): this composer edits the
   * text of a message already in the stream instead of composing a new one —
   * the same input (`/` skill menu and chips, dictation, quotes, auto-grow),
   * minus attachments, model, approval mode, context ring and drafts, with
   * Cancel / Save in place of Send. `onSave` gets the trimmed text, which may
   * be empty (the caller decides whether that is a remove).
   */
  edit?: {
    initial: string;
    onChange(text: string): void;
    onSave(text: string): void;
    onCancel(): void;
  };
}
// One glyph size across the action buttons so they read as a matched set and
export interface NewChatSetup {
  hostId: string | null;
  /** The model the chat will run on (explicit pick, else the host's own). */
  model: string | null;
  onModel(modelId: string): void;
  /** The mode in force, or null while the host's default is unreported. */
  mode: PermissionMode | null;
  onMode(mode: PermissionMode): void;
  effort: EffortLevel | null;
  onEffort(effort: EffortLevel | null): void;
  /** The shared account the chat starts on; null is "By strategy". */
  accountId: string | null;
  onAccount(accountId: string | null): void;
}

export function Composer({
  chatId,
  dictationChatId,
  folder,
  dictationFactory,
  dictationModeFactory,
  sendTarget,
  setup,
  sendRequest = 0,
  onSent,
  autoFocus,
  edit,
}: Props): React.ReactElement {
  const dictationOn = useExperimental('experimentalDictation');
  const colors = useTheme();
  // The new-chat screen's composer (`sendTarget` set) has no chat yet, so
  // `chatId` is a new-chat DRAFT's own id, not a chatId — its text is synced
  // through the new-chat-draft store (spec/14 § New chat drafts), which also
  // carries the draft's folder/host/model, rather than the per-chat
  // composer-draft store every other composer uses.
  const isNewChatDraft = sendTarget !== undefined;
  const getDraftText = (id: string): string =>
    isNewChatDraft ? (useNewChatDraftStore.getState().get(id)?.text ?? '') : getComposerDraft(id);
  const setDraftText = (id: string, text: string): void => {
    if (isNewChatDraft) useNewChatDraftStore.getState().update(id, { text });
    else setComposerDraft(id, text);
  };
  const setDraftFocused = (id: string, isFocused: boolean): string | undefined =>
    isNewChatDraft
      ? useNewChatDraftStore.getState().setFocused(id, isFocused)
      : useComposerDraftStore.getState().setFocused(id, isFocused);
  // spec/15 § Composer — unsent text belongs to the chat it was typed in, so it
  // is seeded from that chat's stored draft and written back as it is typed.
  const [draft, setDraft] = React.useState(() => (edit ? edit.initial : getDraftText(chatId)));
  // An editor owns its text: nothing it types reaches the chat's unsent draft.
  const editRef = React.useRef(edit);
  editRef.current = edit;
  const draftRef = React.useRef(draft);
  draftRef.current = draft;
  // spec/15 § Composer — quotes: leading `> ` blocks of the draft are cards
  // above the input; the input (cursor, `/` menu, chips) works on `body` only.
  const { quotes, body } = React.useMemo(() => splitQuotes(draft), [draft]);
  // Persist SYNCHRONOUSLY with the state update rather than from an effect: an
  // effect keyed on [chatId, draft] fires once with the new chatId and the
  // previous chat's text still in state, writing chat A's draft onto chat B.
  const updateDraft = React.useCallback(
    (next: string | ((cur: string) => string)): void => {
      const value = typeof next === 'function' ? next(draftRef.current) : next;
      draftRef.current = value;
      setDraft(value);
      if (editRef.current) editRef.current.onChange(value);
      else setDraftText(chatId, value);
    },
    [chatId],
  );
  // Re-seed if this composer is reused for a different chat (the screen is not
  // guaranteed to remount). Never writes, so it cannot cross-contaminate.
  React.useEffect(() => {
    if (editRef.current) return;
    const stored = getDraftText(chatId);
    draftRef.current = stored;
    setDraft(stored);
  }, [chatId]);
  // Text put into this chat's draft from OUTSIDE the composer (a queued-message
  // edit that lost the race, spec/04 § Edit) shows up here unless the user is
  // typing — a focused composer is never overwritten under the cursor.
  // Subscribed imperatively: a hook selector re-rendered the composer on the
  // echo of every keystroke's own write to this store.
  React.useEffect(() => {
    if (editRef.current) return;
    const apply = (): void => {
      const stored = isNewChatDraft
        ? (useNewChatDraftStore.getState().drafts[chatId]?.text ?? '')
        : (useComposerDraftStore.getState().drafts[chatId] ?? '');
      if (stored === draftRef.current) return;
      const focused = isNewChatDraft
        ? useNewChatDraftStore.getState().focused[chatId]
        : useComposerDraftStore.getState().focused[chatId];
      if (focused) return;
      draftRef.current = stored;
      setDraft(stored);
    };
    apply();
    return isNewChatDraft
      ? useNewChatDraftStore.subscribe(apply)
      : useComposerDraftStore.subscribe(apply);
  }, [chatId]);
  const row = useChatStore((s) => s.chats[chatId]);

  // Where the cursor sits, kept in sync via the TextInput's own
  // `onSelectionChange`. Paired with the text it was measured against, so a
  // render that sees the new draft with the old position falls back to "end".
  const [cursorState, setCursorState] = React.useState({ text: '', pos: 0 });
  const cursorPos = cursorState.text === body ? cursorState.pos : body.length;
  // Only the selection START drives rendering; the END tells a collapsed cursor
  // from a real selection for Backspace-removes-a-chip.
  const selectionEndRef = React.useRef(0);
  const inputRef = React.useRef<TextInputInstance>(null);
  // A completion/backspace-chip-removal computes the new cursor position
  // itself, but can only apply it once the input actually holds the new text
  // — set here and consumed once `draft` next changes (see the effect below).
  const pendingCursorRef = React.useRef<number | null>(null);
  const [forcedSelection, setForcedSelection] = React.useState<{
    start: number;
    end: number;
  } | null>(null);
  React.useEffect(() => {
    const pos = pendingCursorRef.current;
    if (pos === null) return;
    pendingCursorRef.current = null;
    // Controlled `selection`, applied one commit AFTER the text: an imperative
    // `setNativeProps` raced the native text update on Android and the cursor
    // stayed at the start. Cleared again by the next typing / cursor move.
    setForcedSelection({ start: pos, end: pos });
    setCursorState({ text: body, pos });
    selectionEndRef.current = pos;
  }, [body]);
  // Android's back button hides the keyboard but leaves the TextInput focused,
  // and a focused composer holds back a draft change from another surface
  // (spec/14 § Composer) until it blurs — so a message sent elsewhere never
  // cleared this composer. Hiding the keyboard is the user leaving the field.
  React.useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      if (inputRef.current?.isFocused()) inputRef.current.blur();
    });
    return () => sub.remove();
  }, []);

  const files = useComposerAttachments(chatId, isNewChatDraft, edit !== undefined, inputRef);
  const { attachments } = files;
  const menus = useComposerMenus({
    body,
    draft,
    quotes,
    cursorPos,
    folder,
    row,
    setup,
    updateDraft,
    pendingCursorRef,
    inputRef,
  });
  const { chipTokens, knownChipNames } = menus;
  const { disabled } = useHostGate();
  const running = isRunning(row);
  const agent = useAgentControls(chatId, row, setup);
  const stopTurn = (): void => {
    getWs().send({ type: 'chat.stop_request', chatId });
  };

  // Dictation sends through the same path as the button; the ref is set below.
  const submitRef = React.useRef<() => void>(() => {});
  const dictation = useComposerDictation({
    chatId,
    isNewChatDraft,
    edit,
    editRef,
    row,
    body,
    cursorPos,
    draftRef,
    updateDraft,
    pendingCursorRef,
    inputRef,
    submitRef,
    dictationChatId,
    dictationFactory,
    dictationModeFactory,
  });
  const { micState, livePreviewOn } = dictation;
  const send = useComposerSend({
    chatId,
    isNewChatDraft,
    sendTarget,
    onSent,
    row,
    edit,
    attachments,
    draftRef,
    updateDraft,
    addAttachments: files.addAttachments,
    chooseModel: agent.chooseModel,
    dictatedSendRef: dictation.dictatedSendRef,
  });
  submitRef.current = send.sendDraft;
  const { hookBlock } = send;

  // Send while dictating ends the dictation and sends it with anything typed;
  // mid-transcription it waits for the words to land.
  const submit = (): void => {
    if (micState !== 'idle') {
      dictation.sendAfterDictationRef.current = true;
      if (micState === 'recording') void dictation.commitDictation();
      return;
    }
    send.sendDraft();
  };
  const sendDraftRef = React.useRef(submit);
  sendDraftRef.current = submit;
  // New-chat screen: a bump of `sendRequest` sends what the composer holds.
  const lastSendRequest = React.useRef(sendRequest);
  React.useEffect(() => {
    if (sendRequest === lastSendRequest.current) return;
    lastSendRequest.current = sendRequest;
    sendDraftRef.current();
  }, [sendRequest]);

  const sendDisabled =
    !edit && draft.trim().length === 0 && attachments.length === 0 && micState === 'idle';
  // Stop REPLACES Send while a turn runs and there is nothing to send. The
  // moment there is text or an attachment Send is back, and that send is queued
  // by the host behind the running turn (spec/04 ## Message queueing). Stop is
  // offered by the shared rule (a live turn, or a blocker a stop releases).
  const showStop =
    !edit &&
    modelHasCapability(row?.model, 'interrupt') &&
    stopOffered(row?.chatStatus) &&
    sendDisabled;
  // spec/15 § Skill autocomplete — chips: the mirror only exists while there is
  // a chip to draw, and never over the dictation mirror.
  const showChipMirror = !livePreviewOn && chipTokens.length > 0;
  const [addMenuOpen, setAddMenuOpen] = React.useState(false);
  // The + menu's entries; the + is disabled while the host can't take a file.
  const onAdd = (id: string): void => {
    if (disabled) return;
    if (id === 'skill') menus.startSkill();
    else if (id === 'camera') void files.takePhoto();
    else if (id === 'image') void files.pickImage();
    else if (id === 'file') void files.pickDocument();
    else if (id === 'sketch') files.setSketching(true);
  };

  return (
    <View
      ref={dictation.rootRef}
      collapsable={false}
      onLayout={dictation.checkInWindow}
      style={{
        paddingTop: space.sm,
        paddingHorizontal: 10,
        paddingBottom: space.sm,
        gap: space.xs,
        backgroundColor: colors.paperRaised,
        borderTopWidth: 1,
        borderColor: colors.lineSoft,
      }}
    >
      {hookBlock ? (
        <HookBlockSheet
          results={hookBlock.results}
          onUseSuggestion={(suggestion) => {
            updateDraft(suggestion);
            send.reattach(hookBlock);
          }}
          onEdit={() => send.reattach(hookBlock)}
          onSendAnyway={() => send.sendAnyway(hookBlock)}
        />
      ) : null}
      <QuoteCards quotes={quotes} body={body} updateDraft={updateDraft} />
      <AttachmentChips chatId={chatId} files={files} />
      <SuggestionMenus menus={menus} />
      <DictationStatus dictation={dictation} editing={edit !== undefined} />
      <ComposerField
        dictation={dictation}
        menus={menus}
        inputRef={inputRef}
        body={body}
        autoFocus={(autoFocus ?? isNewChatDraft) || edit !== undefined}
        edit={edit !== undefined}
        dictationOn={dictationOn}
        forcedSelection={forcedSelection}
        showChipMirror={showChipMirror}
        onLaidOut={files.onInputLaidOut}
        onChangeText={(text) => {
          // spec/15 § Composer — a long paste becomes a document attachment.
          const pasted = edit ? null : extractLongPaste(body, text);
          if (pasted !== null) {
            void files.attachPastedText(pasted.inserted);
            text = pasted.remaining;
          }
          updateDraft(joinQuotes(quotes, text));
          // Typing lands the cursor at the end of what was typed;
          // `onSelectionChange` overrides it wherever the cursor moves without typing.
          setCursorState({ text, pos: text.length });
          selectionEndRef.current = text.length;
          setForcedSelection(null);
        }}
        onSelectionChange={(start, end) => {
          setCursorState({ text: body, pos: start });
          selectionEndRef.current = end;
          setForcedSelection(null);
        }}
        onBackspaceChip={() => {
          // Backspace right after a chip removes the whole `/<skill> `, for a collapsed cursor only.
          if (selectionEndRef.current !== cursorPos) return;
          const chip = chipEndingAt(body, cursorPos, knownChipNames);
          if (!chip) return;
          updateDraft(joinQuotes(quotes, body.slice(0, chip.start) + body.slice(cursorPos)));
          pendingCursorRef.current = chip.start;
        }}
        onFocus={() => {
          if (!edit) setDraftFocused(chatId, true);
        }}
        onBlur={() => {
          // spec/14 § Composer — a draft that arrived from another surface while
          // this composer had focus is held back; losing focus resolves it.
          if (edit) return;
          const applied = setDraftFocused(chatId, false);
          if (applied !== undefined) updateDraft(applied);
        }}
        onAdd={() => setAddMenuOpen(true)}
      />
      <ComposerActionRow
        chatId={chatId}
        row={row}
        setup={setup}
        agent={agent}
        edit={edit}
        isNewChatDraft={isNewChatDraft}
        running={running}
        draft={draft}
        showStop={showStop}
        sendDisabled={sendDisabled}
        submit={submit}
        stopTurn={stopTurn}
      />
      <ComposerMenus
        row={row}
        setup={setup}
        agent={agent}
        dictation={dictation}
        menus={menus}
        addMenuOpen={addMenuOpen}
        setAddMenuOpen={setAddMenuOpen}
        onAdd={onAdd}
      />
    </View>
  );
}
