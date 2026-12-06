import type { JSX } from 'react';
import { useEffect, useRef } from 'react';
import { stopOffered } from '@patch/wire';
import { useCompactActions } from '../../lib/composerActionsLayout.js';
import { shortcutLabel } from '../../lib/shortcuts.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { providerConnectedForModel, usePreferencesStore } from '../../stores/preferencesStore.js';
import { ComposerInput, DictationStatus } from './ComposerInput.js';
import { JobMenu } from './JobMenu.js';
import { SkillMenu } from './SkillMenu.js';
import { useComposerInput, type SubmitFn } from './useComposerInput.js';

interface Props {
  chatId: string;
  initialText: string;
  onChange?(text: string): void;
  onSave(text: string): void;
  onCancel(): void;
  /** Saving an emptied message is allowed (it removes the queued message). */
  allowEmpty?: boolean;
}

/** Edits a sent message's text in place: Cancel/Save instead of Send, ⌘↵ to save, no attachments, call, model or drafts. */
export function MessageEditor({
  chatId,
  initialText,
  onChange,
  onSave,
  onCancel,
  allowEmpty = false,
}: Props): JSX.Element {
  const offline = usePresenceStore((s) => s.connection) !== 'connected';
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const model = useChatStore((s) => s.chats[chatId]?.model);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? null);
  const folder = useChatStore((s) => s.chats[chatId]?.folder ?? '');
  const running = stopOffered(useChatStore((s) => s.chats[chatId]?.chatStatus));
  const signedOut =
    usePreferencesStore((s) => providerConnectedForModel(s.shared, model)) === false;
  const submitRef = useRef<SubmitFn | null>(null);
  const input = useComposerInput({
    chatId,
    newChatDraftId: undefined,
    hostId,
    folder,
    accountModel: model,
    selectedModel: undefined,
    edit: { initialText, ...(onChange ? { onChange } : {}) },
    editingTurn: undefined,
    voiceDisabled: offline || !hostOnline,
    offline,
    running,
    autoFocus: false,
    resolveChatId: undefined,
    submitRef,
  });
  const { value, att, dictation, skills, jobs, formRef, inputRef, micMenu } = input;

  function save(text: string): boolean {
    const edited = text.trim();
    if (!edited && !allowEmpty) return false;
    onSave(edited);
    return true;
  }
  submitRef.current = save;
  const hasContent = value.trim().length > 0 || att.all.length > 0 || dictation.micState !== 'idle';

  // Opened by a click, to type: it takes the cursor, caret at the end.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const actionsRef = useRef<HTMLDivElement>(null);
  const compactActions = useCompactActions(actionsRef);

  return (
    <form
      ref={formRef}
      className={`composer composer-editing${att.dragActive ? ' composer-drag-active' : ''}`}
      data-testid="msg-editor"
      data-chat-id={chatId}
      onSubmit={(e) => {
        e.preventDefault();
        if (dictation.micState !== 'idle') dictation.requestSend();
        else save(value);
      }}
      {...att.drop}
    >
      {att.dragActive ? (
        <div className="composer-drop-hint" data-testid="composer-drop-hint" aria-hidden>
          {att.blocked ? 'Can’t attach right now' : 'Drop to attach'}
        </div>
      ) : null}
      {skills.menu ? (
        <SkillMenu
          menu={skills.menu}
          providerLabel={skills.providerLabel}
          skillData={skills.skillData}
        />
      ) : null}
      {jobs.menu ? <JobMenu menu={jobs.menu} /> : null}
      <DictationStatus dictation={dictation} />
      <div className="composer-row">
        <ComposerInput
          input={input}
          inputTestId="msg-edit-input"
          placeholder={offline ? 'Reconnecting…' : 'Type a message'}
          disabled={signedOut}
          requireChord
          onSubmit={() => (dictation.micState !== 'idle' ? dictation.requestSend() : save(value))}
          onEscape={() => {
            onCancel();
            return true;
          }}
        />
        <div
          ref={actionsRef}
          className={compactActions ? 'composer-actions is-compact' : 'composer-actions'}
        >
          <div className="composer-actions-end">
            <button
              type="button"
              className="msg-edit-cancel"
              data-testid="msg-edit-cancel"
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="msg-edit-save"
              data-testid="msg-edit-save"
              disabled={!allowEmpty && !hasContent}
            >
              Save
              <span className="btn-chord" data-testid="msg-edit-save-chord" aria-hidden="true">
                {shortcutLabel('⌘↵')}
              </span>
            </button>
          </div>
        </div>
      </div>
      {micMenu.menu}
    </form>
  );
}
