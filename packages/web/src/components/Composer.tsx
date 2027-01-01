import { Link } from 'react-router-dom';
import type { JSX, MutableRefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  ListPlus,
  Send,
  Square,
  Paperclip,
  PenLine,
  Clock,
  Zap,
  Plus,
  SquareSlash,
} from 'lucide-react';
import { backendIdForModel, accountServesModel, sendLabel, stopOffered } from '@patch/wire';
import { useCompactActions } from '../lib/composerActionsLayout.js';
import { startDictationMode } from '../lib/dictationMode.js';
import { startDictationPreview } from '../lib/dictationPreview.js';
import type { OutgoingFile } from '../lib/outgoingAttachments.js';
import { shortcutTitle } from '../lib/shortcuts.js';
import type { VoiceRecording, VoiceRecorderDeps } from '../lib/voiceRecorder.js';
import {
  hostOutage,
  useChatStore,
  usePresenceStore,
  providerConnectedForModel,
  usePreferencesStore,
  answerRequest,
  pressCounts,
  type OpenRequest,
} from '@patch/client';
import { CONNECT_PATH, providerNameForModel } from './ClaudeDisconnectedBanner.js';
import { ChatModelControl } from './ChatModelControl.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { ContextRing } from './ContextRing.js';
import { DateTimeField } from './DateTimeField.js';
import { EffortControl } from './EffortControl.js';
import { AttachmentChips } from './composer/AttachmentChips.js';
import { CallControls } from './composer/CallControls.js';
import { ComposerInput, DictationStatus } from './composer/ComposerInput.js';
import { ICON_SIZE } from './composer/MicButton.js';
import { FileMenu } from './composer/FileMenu.js';
import { JobMenu } from './composer/JobMenu.js';
import { PermissionControl } from './composer/PermissionControl.js';
import { SkillMenu } from './composer/SkillMenu.js';
import { useComposerInput, type SubmitFn } from './composer/useComposerInput.js';
import { useSendPipeline, type SendOptions } from './composer/useSendPipeline.js';
import { openPath } from '../lib/open.js';
import { answerFor, type Answerer, type Answering } from './decisions/deckView.js';

export interface ComposerProps {
  chatId: string;
  /** A new chat's picked host (null until it has one); an existing chat's comes from the chat store. */
  hostId?: string | null;
  selectedModel?: string;
  /** A new chat's picked folder, sourcing the `/` skill menu; an existing chat's comes from the chat store. */
  folder?: string;
  /** Resolve `false` to say the send failed: the composer restores the text and files. */
  onSend(message: string, opts: SendOptions): void | boolean | Promise<void | boolean>;
  /** Creates the real chat when `chatId` is the 'new' placeholder; null aborts. */
  resolveChatId?(): Promise<string | null>;
  onScheduleSend?(message: string, at: string): Promise<void>;
  /** Queue the input on the chat's task list instead of sending; resolve `false` to keep it. */
  onAddToTodo?(message: string, files: OutgoingFile[]): Promise<boolean>;
  /** Scopes attachments of a not-yet-created chat; defaults to `chatId`. */
  newChatDraftId?: string;
  onStartCall?(): void;
  /** False where the chat's header carries the call button (spec/14 § Chat header). */
  showCall?: boolean;
  onStartMeeting?(): void;
  recorderFactory?(deps?: VoiceRecorderDeps): Promise<VoiceRecording>;
  transcribeClip?(clip: Blob): Promise<{ transcript: string }>;
  previewFactory?: typeof startDictationPreview;
  dictationModeFactory?: typeof startDictationMode;
  autoFocus?: boolean;
  /** Stops the running turn; the Stop button shows only when this is given. */
  onStop?(): void;
  placeholder?: string;
  /** The main composer re-sending an earlier turn: `text` fills the box (bump `n` to refill); sending forks from it. */
  editingTurn?: { text: string; n: number; onCancel(): void };
  /** Only the input (Add, the text, dictation) and Send, in one row: the Inbox's reply box (spec/14 § Inbox). */
  minimal?: boolean;
  /** The open decision card: Send answers it, and the dock's buttons answer it through `answerRef`. */
  answering?: Answering | undefined;
  /** The open request: Send denies it, with the words typed as the reason. */
  denying?: OpenRequest | undefined;
  answerRef?: MutableRefObject<Answerer | null>;
}

/**
 * The Stop and Send icons, both always in the DOM. The first letter typed while a turn runs turns
 * Stop into Send, and swapping the icon node there makes Chromium end its undo group, so ⌘Z left
 * that letter behind.
 */
function TurnIcon({ stop }: { stop: boolean }): JSX.Element {
  const shown = (on: boolean) => (on ? {} : { display: 'none' });
  return (
    <>
      <Square size={ICON_SIZE} aria-hidden style={shown(stop)} />
      <Send size={ICON_SIZE} aria-hidden style={shown(!stop)} />
    </>
  );
}

export function Composer({
  chatId,
  hostId: pickedHostId,
  folder: pickedFolder,
  onSend,
  selectedModel,
  resolveChatId,
  onScheduleSend,
  onAddToTodo,
  newChatDraftId,
  onStartCall,
  showCall,
  onStartMeeting,
  recorderFactory,
  transcribeClip,
  previewFactory,
  dictationModeFactory,
  autoFocus = false,
  onStop,
  placeholder = 'Type a message',
  editingTurn,
  minimal = false,
  answering,
  denying,
  answerRef,
}: ComposerProps): JSX.Element {
  const offline = usePresenceStore((s) => s.connection) !== 'connected';
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const storedModel = useChatStore((s) => s.chats[chatId]?.model);
  const storedStatus = useChatStore((s) => s.chats[chatId]?.chatStatus);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? pickedHostId ?? null);
  const folder = useChatStore((s) => s.chats[chatId]?.folder ?? pickedFolder ?? '');
  const running = stopOffered(storedStatus);
  const accountModel = selectedModel ?? storedModel;
  const claudeDisconnected =
    usePreferencesStore((s) => providerConnectedForModel(s.shared, accountModel)) === false;
  const voiceDisabled = offline || !hostOnline;
  const isNewChat = chatId === 'new';
  const hostAccounts = usePresenceStore((s) =>
    hostId ? (s.hosts[hostId]?.accounts[backendIdForModel(accountModel)] ?? null) : null,
  );
  const [usageNow, setUsageNow] = useState(() => Date.now());
  const outage = hostOutage(
    (hostAccounts?.accounts ?? []).filter((a) => accountServesModel(a, accountModel)),
    usageNow,
  );
  const outOfUsage = !claudeDisconnected && outage !== null;
  const outageResetsAt = outage?.soonest?.resetsAt;
  useEffect(() => {
    if (outageResetsAt === undefined) return;
    const id = window.setTimeout(
      () => setUsageNow(Date.now()),
      Math.max(0, outageResetsAt - Date.now()) + 1000,
    );
    return () => window.clearTimeout(id);
  }, [outageResetsAt]);
  const sendBlocked = claudeDisconnected;

  const submitRef = useRef<SubmitFn | null>(null);
  const input = useComposerInput({
    chatId,
    newChatDraftId,
    hostId,
    folder,
    accountModel,
    selectedModel,
    edit: undefined,
    editingTurn,
    voiceDisabled,
    offline,
    running,
    autoFocus,
    resolveChatId,
    submitRef,
    recorderFactory,
    transcribeClip,
    previewFactory,
    dictationModeFactory,
  });
  const { value, att, dictation, skills, jobs, files, formRef, inputRef, micMenu } = input;
  const { micState } = dictation;
  const send = useSendPipeline({
    att,
    value,
    setValue: input.setValue,
    onSend,
    sendBlocked,
    running,
    canStop: !!onStop,
    onScheduleSend,
    onAddToTodo,
  });
  // An answer pressed while dictation is still landing keeps the card it was pressed on.
  const heldAnswer = useRef<Answering | undefined>(undefined);
  useEffect(() => {
    if (micState === 'idle') heldAnswer.current = undefined;
  }, [micState]);
  submitRef.current = (text, flags) => {
    const answer = heldAnswer.current ?? answering;
    heldAnswer.current = undefined;
    return send.submit(text, { ...flags, ...(answer ? { answer } : {}) });
  };

  const actionsRef = useRef<HTMLDivElement>(null);
  const compactActions = useCompactActions(actionsRef);
  const hasContent = value.trim().length > 0 || att.all.length > 0 || micState !== 'idle';
  const showStop = (running || send.pendingSend) && !!onStop && !hasContent;
  const sendEndsLabel = sendLabel(storedStatus, hasContent);

  const sendMenu = useContextMenu();
  const addMenu = useContextMenu();
  // Opens the skill list without needing to know to type `/`: puts a `/` at
  // the caret (after a space if it would otherwise glue onto a word) and the
  // existing autocomplete takes over from there.
  function startSkill(): void {
    const { body, cursorPos, setBody, pendingCursorRef } = input;
    const at = Math.min(cursorPos, body.length);
    const glue = at > 0 && !/\s/.test(body.charAt(at - 1)) ? ' ' : '';
    setBody(`${body.slice(0, at)}${glue}/${body.slice(at)}`);
    pendingCursorRef.current = at + glue.length + 1;
    skills.reopen();
    inputRef.current?.focus();
  }
  const addMenuItems: ContextMenuItem[] = [
    { id: 'skill', label: 'Skill', icon: <SquareSlash size={14} aria-hidden />, run: startSkill },
    {
      id: 'attach',
      label: 'File or image',
      icon: <Paperclip size={14} aria-hidden />,
      run: att.pickFile,
    },
    {
      id: 'sketch',
      label: 'Sketch',
      icon: <PenLine size={14} aria-hidden />,
      run: att.startSketch,
    },
  ];
  const sendMenuItems: ContextMenuItem[] = [
    ...(onScheduleSend && att.all.length === 0
      ? [
          {
            id: 'scheduled-send',
            label: 'Scheduled send',
            icon: <Clock size={ICON_SIZE} aria-hidden />,
            run: send.openSchedule,
          },
        ]
      : []),
    {
      id: 'send-interrupt',
      label: 'Send, interrupt immediately',
      icon: <Zap size={ICON_SIZE} aria-hidden />,
      run: () => void send.submit(value, { interrupt: true }),
    },
    {
      id: 'send-after-finished',
      label: 'Send, wait until agent finished',
      icon: <Send size={ICON_SIZE} aria-hidden />,
      run: () => void send.submit(value, { afterTurn: true }),
    },
    ...(onAddToTodo && !isNewChat && micState === 'idle'
      ? [
          {
            id: 'add-to-todo',
            label: 'Add to todo list',
            icon: <ListPlus size={ICON_SIZE} aria-hidden />,
            run: send.addToTodo,
          },
        ]
      : []),
  ];

  /** Deny the open request with the words typed, which are then the reason and not a message. Files stay in the composer. */
  function denyWithWords(request: OpenRequest): void {
    if (!pressCounts(request.requestId)) return;
    const reason = value.trim();
    void answerRequest(request, { allow: false, ...(reason ? { reason } : {}) });
    input.setValue('');
  }

  function handleSubmit(interrupt = false, answer = answering): void {
    if (denying) {
      if (value.trim() !== '' && micState === 'idle') denyWithWords(denying);
      return;
    }
    if (micState !== 'idle') {
      heldAnswer.current = answer;
      dictation.requestSend();
    } else send.submit(value, { interrupt, ...(answer ? { answer } : {}) });
  }
  if (answerRef) {
    answerRef.current = {
      send(cardId, picks) {
        if (answering?.card.id !== cardId) return false;
        handleSubmit(false, picks ? { ...answering, picks } : answering);
        return true;
      },
      deny(requestId) {
        if (denying?.requestId === requestId) denyWithWords(denying);
      },
      hasContent: () => value.trim().length > 0 || att.all.length > 0,
    };
  }
  const answerCheck = answering ? answerFor(answering, value, att.all.length > 0) : null;
  const denyWhy = denying && att.all.length > 0 ? 'A reason is words only.' : null;
  const sendOff = denying
    ? value.trim() === '' || att.all.length > 0
    : answerCheck
      ? !answerCheck.ok && micState === 'idle'
      : !hasContent;

  // Esc, once the menus and dictation have declined it: leave an earlier-turn edit, else stop the turn.
  function onEscape(): boolean {
    if (editingTurn) editingTurn.onCancel();
    else if (running && onStop) onStop();
    else return false;
    return true;
  }

  return (
    <form
      ref={formRef}
      className={`composer${att.dragActive ? ' composer-drag-active' : ''}${editingTurn ? ' composer-editing-turn' : ''}${minimal ? ' is-minimal' : ''}`}
      data-testid="composer"
      data-chat-id={chatId}
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
      {...att.drop}
    >
      {editingTurn ? (
        <div className="composer-edit-banner" data-testid="composer-edit-banner">
          <span>Editing from this message</span>
          <button
            type="button"
            className="msg-edit-cancel"
            data-testid="composer-edit-cancel"
            onClick={editingTurn.onCancel}
          >
            Cancel
          </button>
        </div>
      ) : null}
      {claudeDisconnected && !isNewChat ? (
        <div className="composer-signed-out" data-testid="composer-signed-out" role="status">
          <span>Sign in to {providerNameForModel(accountModel)} to send messages.</span>
          <Link to={CONNECT_PATH}>Sign in</Link>
        </div>
      ) : null}
      {att.dragActive ? (
        <div className="composer-drop-hint" data-testid="composer-drop-hint" aria-hidden>
          {att.blocked ? 'Can’t attach right now' : 'Drop to attach'}
        </div>
      ) : null}
      {skills.menu ? <SkillMenu menu={skills.menu} providerLabel={skills.providerLabel} /> : null}
      {jobs.menu ? <JobMenu menu={jobs.menu} /> : null}
      {files.menu ? <FileMenu menu={files.menu} /> : null}
      {(denyWhy ??
      (answerCheck && !answerCheck.ok && hasContent && micState === 'idle'
        ? answerCheck.problem
        : null)) ? (
        <div className="composer-answer-why" role="status" data-testid="composer-answer-why">
          {denyWhy ?? (answerCheck?.ok === false ? answerCheck.problem : null)}
        </div>
      ) : null}
      <AttachmentChips att={att} />
      <DictationStatus dictation={dictation} />
      <div className="composer-row">
        <ComposerInput
          input={input}
          inputTestId="composer-input"
          placeholder={placeholder}
          disabled={claudeDisconnected && !isNewChat}
          requireChord={false}
          onSubmit={handleSubmit}
          onEscape={onEscape}
          addButton={
            <button
              type="button"
              className="composer-add-btn"
              data-testid="composer-add-btn"
              aria-label="add to message"
              aria-haspopup="menu"
              title="Add"
              onClick={(e) =>
                addMenu.openAbove(
                  e.currentTarget,
                  e.currentTarget.closest('.composer-input-wrap') ?? e.currentTarget,
                )
              }
              disabled={att.blocked}
            >
              <Plus size={ICON_SIZE} aria-hidden />
            </button>
          }
        />
        <div
          ref={actionsRef}
          className={compactActions ? 'composer-actions is-compact' : 'composer-actions'}
        >
          {minimal ? null : (
            <>
              <CallControls
                chatId={chatId}
                iconSize={ICON_SIZE}
                voiceDisabled={voiceDisabled}
                resolveChatId={resolveChatId}
                onStartCall={onStartCall}
                showCall={showCall !== false}
                onStartMeeting={onStartMeeting}
                onOpenVoiceSettings={() => openPath('/settings/voice')}
              />
              <div className="composer-settings">
                {isNewChat ? null : <PermissionControl chatId={chatId} iconSize={ICON_SIZE} />}
                {micState === 'idle' ? <ChatModelControl chatId={chatId} /> : null}
                <EffortControl chatId={chatId} />
              </div>
            </>
          )}
          <div className="composer-actions-end">
            {minimal ? null : <ContextRing chatId={chatId} />}
            {showStop ? (
              <button
                type="button"
                className="stop-btn"
                data-testid="stop-btn"
                aria-label="stop turn"
                title={shortcutTitle('Stop', 'Esc')}
                onClick={onStop}
                disabled={offline}
              >
                <TurnIcon stop />
              </button>
            ) : (
              <button
                type="submit"
                className="send-btn"
                data-testid="send-btn"
                aria-label={sendEndsLabel ?? 'send message'}
                title={
                  sendEndsLabel
                    ? shortcutTitle(sendEndsLabel, '↵')
                    : outOfUsage
                      ? 'Out of usage — will queue until it resets'
                      : editingTurn
                        ? shortcutTitle('Save edit', '↵')
                        : running
                          ? shortcutTitle('Queue', '↵')
                          : shortcutTitle('Send', '↵')
                }
                disabled={sendBlocked || att.resolving || sendOff}
                onContextMenu={sendMenu.openAt}
              >
                <TurnIcon stop={false} />
              </button>
            )}
          </div>
        </div>
      </div>
      <ContextMenu
        anchor={addMenu.anchor}
        items={addMenuItems}
        onClose={addMenu.close}
        label="Add to message"
        testId="add-menu"
      />
      {micMenu.menu}
      <ContextMenu
        anchor={sendMenu.anchor}
        items={sendMenuItems}
        onClose={sendMenu.close}
        label="Send options"
        testId="send-menu"
      />
      {send.scheduling ? (
        <div className="composer-schedule" data-testid="schedule-send">
          <DateTimeField
            label="Send at"
            value={send.scheduling.at}
            onChange={(at) => send.setScheduling({ at, error: null })}
            testId="schedule-at"
          />
          <button
            type="button"
            data-testid="schedule-confirm"
            onClick={() => void send.confirmSchedule()}
          >
            Schedule
          </button>
          <button
            type="button"
            data-testid="schedule-cancel"
            onClick={() => send.setScheduling(null)}
          >
            Cancel
          </button>
          {send.scheduling.error ? (
            <span role="alert" data-testid="schedule-error">
              {send.scheduling.error}
            </span>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
