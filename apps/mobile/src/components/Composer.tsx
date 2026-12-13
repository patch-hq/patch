// Chat-detail composer: multi-line input with attach, mic, settings and send.
// This file only composes; each concern lives in composer/ (draft, slash menus,
// attachments, dictation, sending, settings), as on desktop.
//
// The mic dictates into this composer's own input and never sends by itself
// (spec/07 § Dictation into the composer), which is distinct from a voice note
// that auto-sends as a new turn. Send and mic are daemon-dependent: when the
// link is down they render disabled with a reason that names the cause.

import { isAskOutstanding } from '../lib/askDone';
import React from 'react';
import { View, type TextInputInstance } from 'react-native';
import { HookBlockSheet } from './HookBlockSheet';
import { SkillPreviewSheet } from './SkillPreviewSheet';
import { ContextRing } from './ContextRing';
import { AttachmentStrip } from './composer/AttachmentStrip';
import { ComposerField } from './composer/ComposerField';
import { DictationWave, RetryClip } from './composer/DictationWave';
import { QuoteCards } from './composer/QuoteCards';
import { SendButton } from './composer/SendButton';
import { SlashMenu } from './composer/SlashMenu';
import { Toolbar } from './composer/Toolbar';
import { ACTION_HEIGHT } from './composer/metrics';
import { useAttachments } from './composer/useAttachments';
import { useChatSettings, type NewChatSetup } from './composer/useChatSettings';
import { useComposerDraft, type ComposerEdit } from './composer/useComposerDraft';
import { useDictation } from './composer/useDictation';
import { useHostLink } from './composer/useHostLink';
import { useSendPipeline, type SendFlags } from './composer/useSendPipeline';
import { useSlashMenu } from './composer/useSlashMenu';
import { startDictation } from '../lib/dictation';
import { useLinkWait } from '../lib/useLinkWait';
import { startDictationMode } from '../lib/dictationMode';
import { joinQuotes } from '../lib/composerQuotes';
import { deriveChatTitle } from '../lib/labels';
import { space, useTheme } from '../lib/theme';
import { useChatStore } from '../stores/chatStore';
import { useExperimental } from '../stores/settingsStore';
import { isRunning } from '../stores/types';

export type { NewChatSetup } from './composer/useChatSettings';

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
   * owns them and the composer's controls read and write these instead.
   */
  setup?: NewChatSetup;
  /** New-chat screen only: bump to send what the composer holds, as if send had been pressed. Starts at 0, which sends nothing. */
  sendRequest?: number;
  /** Chat id the live dictation preview binds to when `chatId` is only a draft key. `null`: no host yet. */
  dictationChatId?: string | null;
  /** A send into `chatId` went out (echoed; delivery follows its uploads). */
  onSent?(chatId: string): void;
  /**
   * Edit mode (spec/15 § Editing a queued message): edits the text of a message
   * already in the stream — the same input, minus attachments, settings, context
   * ring and drafts, with Cancel / Save in place of Send. `onSave` gets the
   * trimmed text, which may be empty (the caller decides whether that is a remove).
   */
  edit?: ComposerEdit;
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
  const colors = useTheme();
  const dictationOn = useExperimental('experimentalDictation');
  // With a `sendTarget`, `chatId` is a new-chat draft's own id, not a chat's.
  const isNewChatDraft = sendTarget !== undefined;
  const editing = edit !== undefined;
  const inputRef = React.useRef<TextInputInstance>(null);
  const row = useChatStore((s) => s.chats[chatId]);
  const hostId = setup ? setup.hostId : (row?.hostId ?? null);
  const link = useHostLink();

  const d = useComposerDraft({ chatId, isNewChatDraft, edit });
  const att = useAttachments({ chatId, isNewChatDraft, edit: editing });
  const settings = useChatSettings({ chatId, row, setup });
  const slash = useSlashMenu({
    d,
    folder,
    hostId,
    model: row?.model,
    focusInput: () => inputRef.current?.focus(),
  });
  const submitRef = React.useRef<(flags?: SendFlags) => void>(() => {});
  const dictation = useDictation({
    chatId,
    dictationChatId,
    isNewChatDraft,
    editing,
    d,
    inputRef,
    label: row ? deriveChatTitle(row) : 'New chat',
    submitRef,
    dictationFactory,
    dictationModeFactory,
  });
  const send = useSendPipeline({
    chatId,
    d,
    att,
    row,
    hostId,
    accountBackend: settings.accountBackend,
    edit,
    sendTarget,
    sendRequest,
    onSent,
    link,
    micState: dictation.micState,
    requestDictationSend: dictation.requestSend,
    chooseModel: settings.chooseModel,
  });
  // The dictation commit sends after an await, so it must see this render's draft and attachments.
  submitRef.current = send.sendDraft;

  const { micState, dictModeOn } = dictation;
  const waiting = useLinkWait();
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
        backgroundColor: colors.paper,
      }}
    >
      {send.hookBlock ? (
        <HookBlockSheet
          results={send.hookBlock.results}
          onUseSuggestion={(suggestion) => {
            d.updateDraft(suggestion);
            send.reattach();
          }}
          onEdit={send.reattach}
          onSendAnyway={send.sendAnyway}
        />
      ) : null}
      <QuoteCards
        quotes={d.quotes}
        onRemove={(i) =>
          d.updateDraft(
            joinQuotes(
              d.quotes.filter((_, j) => j !== i),
              d.body,
            ),
          )
        }
      />
      <AttachmentStrip att={att} disabled={send.resolving} />
      <SlashMenu menu={slash} />
      {dictation.failedClip && micState === 'idle' ? (
        <RetryClip
          onRetry={() => void dictation.retryFailedClip()}
          onDiscard={dictation.discardClip}
        />
      ) : null}
      {dictModeOn || micState !== 'idle' ? (
        <DictationWave
          busy={micState === 'transcribing' || (dictModeOn && dictation.dictPending > 0)}
          listening={micState === 'recording' || dictModeOn}
          busyLabel={dictModeOn ? 'Sending' : waiting ? 'Waiting for connection' : 'Transcribing'}
          onClear={
            editing && !dictModeOn
              ? undefined
              : dictModeOn
                ? dictation.stopDictationMode
                : dictation.cancelDictation
          }
          clearLabel={dictModeOn ? 'Stop dictation mode' : 'Clear dictation'}
          since={dictation.since}
        />
      ) : null}
      <ComposerField
        chatId={chatId}
        inputRef={inputRef}
        d={d}
        slash={slash}
        dictation={dictation}
        att={att}
        editing={editing}
        autoFocus={autoFocus ?? isNewChatDraft}
        resolving={send.resolving}
        placeholder={
          link.linkDown
            ? (link.linkReason ?? 'Disconnected…')
            : isAskOutstanding(row)
              ? 'Answer, or say what to change'
              : 'Message'
        }
        hostDisabled={link.hostDisabled}
        hostDisabledReason={link.hostReason}
        dictationOn={dictationOn}
      />
      <View
        testID="composer-actions-row"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
          minWidth: 0,
          marginTop: space.xs,
        }}
      >
        {editing ? null : (
          <Toolbar
            settings={settings}
            setup={setup}
            hostId={hostId}
            chatHostId={row?.hostId ? row.hostId : null}
            running={isRunning(row)}
            linkDown={link.linkDown}
          />
        )}
        <View testID="composer-actions-spacer" style={{ flex: 1, minWidth: space.xs }} />
        {sendTarget === undefined && !editing ? (
          <ContextRing chatId={chatId} size={ACTION_HEIGHT} />
        ) : null}
        <SendButton send={send} edit={edit} />
      </View>
      <SkillPreviewSheet
        skill={slash.previewSkill}
        frontmatter={slash.previewSkill?.frontmatter ?? {}}
        paths={slash.previewSkill?.paths ?? {}}
        hostId={row?.hostId ?? ''}
        onClose={slash.closePreview}
      />
    </View>
  );
}
