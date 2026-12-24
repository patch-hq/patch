import type { JSX, ReactNode } from 'react';
import { Mic } from 'lucide-react';
import { editAroundDictation } from '../../lib/dictationInsert.js';
import { chordGlyphs } from '../../lib/dictateChord.js';
import { isSubmitChord } from '../../lib/submitChord.js';
import { shortcutTitle } from '../../lib/shortcuts.js';
import { cancelVoiceNote, sendVoiceNote } from '../../lib/voiceController.js';
import { chipEndingAt, useLinkDown, usePresenceStore } from '@patch/client';
import { useUiStore } from '../../stores/uiStore.js';
import { CloseIcon } from '../icons.js';
import { ChipMirror } from './ChipMirror.js';
import { LevelBar } from '../LevelBar.js';
import type { ComposerInput as Input } from './useComposerInput.js';

export const ICON_SIZE = 18;

interface Props {
  input: Input;
  inputTestId: string;
  placeholder: string;
  disabled: boolean;
  /** Where Enter submits: only with a ⌘/Ctrl chord. */
  requireChord: boolean;
  onSubmit(interrupt: boolean): void;
  /** Esc after the menus and dictation have declined it; true when it did something. */
  onEscape(): boolean;
  /** The + button; its presence gives the box room for it. */
  addButton?: ReactNode;
}

/** The message box: quotes above it, the textarea with its chip and live-dictation overlays, and the mic button. */
export function ComposerInput({
  input,
  inputTestId,
  placeholder,
  disabled,
  requireChord,
  onSubmit,
  onEscape,
  addButton,
}: Props): JSX.Element {
  const waiting = useLinkDown();
  const {
    inputRef,
    draftText,
    thread,
    body,
    setBody,
    setThread,
    cursorPos,
    setCursorPos,
    pendingCursorRef,
    shownBody,
    syncCursor,
    syncMirrors,
    dragGrip,
    dictation,
    att,
    skills,
    jobs,
    micMenu,
    showChipMirror,
    suppressPlaceholder,
  } = input;
  const { micState, livePartial, noteActive, dictationNeedsSetup } = dictation;
  const { chipTokens, knownChipNames } = skills;
  const offline = usePresenceStore((s) => s.connection) !== 'connected';
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const voiceDisabled = offline || !hostOnline;
  const dictateChord = useUiStore((s) => s.dictateChord);
  return (
    <div
      className={thread.length > 0 ? 'composer-field has-thread' : 'composer-field'}
      data-testid={thread.length > 0 ? 'composer-quotes' : undefined}
    >
      {thread.map((item, i) =>
        item.kind === 'quote' ? (
          <div key={i} className="composer-quote" data-testid="composer-quote">
            <span className="composer-quote-text">{item.text}</span>
            <button
              type="button"
              className="composer-quote-remove"
              data-testid="composer-quote-remove"
              aria-label="remove quote"
              title="Remove quote"
              onClick={() => {
                setThread(
                  thread.filter((_, j) => j !== i && !(j === i + 1 && thread[j]?.kind === 'reply')),
                );
              }}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        ) : (
          <textarea
            key={i}
            className="composer-reply"
            data-testid="composer-reply"
            aria-label="Reply to quote"
            rows={1}
            value={item.text}
            onChange={(e) =>
              setThread(
                thread.map((t, j) => (j === i ? { kind: 'reply', text: e.target.value } : t)),
              )
            }
          />
        ),
      )}
      {dictation.notice ? (
        <div className="composer-dict-notice" data-testid="dictation-notice" role="status">
          {dictation.notice}
        </div>
      ) : null}
      {micState === 'recording' ? (
        <div
          className="composer-dict-grip"
          data-testid="composer-dict-grip"
          role="separator"
          aria-label="Resize dictation box"
          onPointerDown={dragGrip}
        />
      ) : null}
      <div
        className={`composer-input-wrap${addButton ? ' has-add' : ''}${micState === 'recording' || micState === 'starting' ? ' is-dictating' : ''}`}
      >
        {showChipMirror ? (
          <ChipMirror
            body={body}
            chips={chipTokens}
            providerCommands={skills.providerCommands}
            skillData={skills.skillData}
          />
        ) : null}
        <textarea
          ref={inputRef}
          className="composer-input"
          readOnly={micState === 'transcribing'}
          data-chips={showChipMirror ? 'true' : undefined}
          data-testid={inputTestId}
          placeholder={suppressPlaceholder ? undefined : placeholder}
          onChange={(e) => {
            if (livePartial !== '') {
              // Editing while dictating: the edit lands in the draft and
              // the live words follow the caret.
              const edit = editAroundDictation(
                body,
                cursorPos,
                livePartial,
                e.target.value,
                e.target.selectionStart ?? e.target.value.length,
              );
              if (edit === null) {
                e.target.value = shownBody;
                return;
              }
              setBody(edit.text);
              setCursorPos(edit.caret);
              skills.reopen();
              jobs.reopen();
              return;
            }
            setBody(e.target.value);
            skills.reopen();
            jobs.reopen();
            syncCursor(e.target);
          }}
          onClick={(e) => syncCursor(e.currentTarget)}
          onKeyUp={(e) => syncCursor(e.currentTarget)}
          onSelect={(e) => syncCursor(e.currentTarget)}
          onPaste={att.onPaste}
          onScroll={(e) => syncMirrors(e.currentTarget)}
          onFocus={draftText.onFocus}
          onBlur={draftText.onBlur}
          onKeyDown={(e) => {
            if (noteActive && (e.key === 'Escape' || e.key === 'Enter')) {
              if (e.key === 'Enter' && (e.shiftKey || e.nativeEvent.isComposing)) return;
              e.preventDefault();
              e.stopPropagation();
              if (e.key === 'Escape') cancelVoiceNote();
              else sendVoiceNote();
              return;
            }
            // spec/14 § Skill autocomplete — Backspace right after a chip
            // removes the whole `/<skill> ` in one press rather than eating
            // it one character at a time. Only for a collapsed caret (a real
            // selection deletes normally, as Backspace always has).
            if (e.key === 'Backspace') {
              const el = e.currentTarget;
              if (el.selectionStart !== null && el.selectionStart === el.selectionEnd) {
                const chip = chipEndingAt(body, el.selectionStart, knownChipNames);
                if (chip) {
                  e.preventDefault();
                  setBody(body.slice(0, chip.start) + body.slice(el.selectionStart));
                  pendingCursorRef.current = chip.start;
                  return;
                }
              }
            }
            const menu = jobs.menu ?? skills.menu;
            if (menu) {
              if (menu.size > 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  menu.move(e.key === 'ArrowDown' ? 1 : -1);
                  return;
                }
                if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  menu.pick();
                  return;
                }
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                menu.dismiss();
                return;
              }
            }
            if (e.key === 'Escape' && (dictation.escape() || onEscape())) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            // Chat convention: Enter sends, Shift+Enter inserts a newline. IME
            // composition (e.g. for CJK input) must not be hijacked — Enter there
            // commits the candidate.
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            if (e.shiftKey && !(e.metaKey || e.ctrlKey)) return; // newline
            if (requireChord && !isSubmitChord(e)) return;
            e.preventDefault();
            onSubmit(e.shiftKey);
          }}
          disabled={disabled}
          rows={1}
        />
        <button
          type="button"
          className={`voice-note-btn ${(noteActive && !dictation.noteStarting) || micState === 'recording' || micState === 'transcribing' || (dictation.modeOn && !dictation.modeStarting) ? 'active' : ''}${micState === 'transcribing' ? ' busy' : ''}${dictation.noteStarting || micState === 'starting' || dictation.modeStarting ? ' starting' : ''}`}
          data-testid="voice-note-btn"
          aria-label="dictate into message"
          aria-pressed={noteActive || micState !== 'idle' || dictation.modeOn}
          title={
            !offline && !hostOnline && !dictation.capturing
              ? 'Voice unavailable while the host is offline (audio can’t be queued)'
              : dictationNeedsSetup
                ? 'Set up dictation'
                : micState === 'starting' || dictation.noteStarting || dictation.modeStarting
                  ? 'Starting the microphone…'
                  : micState === 'transcribing'
                    ? waiting
                      ? 'Waiting for connection'
                      : 'Transcribing…'
                    : shortcutTitle('Dictate', chordGlyphs(dictateChord))
          }
          // Only the primary button dictates: a right-click opens the mic
          // menu (onContextMenu), and its own mousedown must not also start
          // a hold-to-talk recording.
          onMouseDown={(e) => {
            if (e.button === 0) dictation.onMicDown(e.timeStamp);
          }}
          onMouseUp={(e) => {
            if (e.button === 0) dictation.onMicUp(e.timeStamp);
          }}
          onContextMenu={(e) => {
            if (
              voiceDisabled ||
              dictationNeedsSetup ||
              noteActive ||
              micState !== 'idle' ||
              dictation.modeOn
            ) {
              e.preventDefault();
              return;
            }
            micMenu.openAt(e);
          }}
          onMouseLeave={(e) => {
            if (dictation.holding()) dictation.onMicUp(e.timeStamp);
          }}
          disabled={(voiceDisabled && !dictation.capturing) || micState === 'transcribing'}
        >
          <Mic size={ICON_SIZE} aria-hidden />
        </button>
        {micState === 'recording' || micState === 'starting' ? (
          <button
            type="button"
            className="composer-dict-cancel"
            data-testid="composer-dict-cancel"
            aria-label="Cancel dictation"
            title="Cancel dictation"
            onClick={dictation.cancel}
          >
            <CloseIcon size={ICON_SIZE} />
          </button>
        ) : null}
        {addButton}
      </div>
    </div>
  );
}

/** The mic level while recording, and the "Dictating…" line while "Keep dictating" is on. */
export function DictationStatus({ dictation }: { dictation: Input['dictation'] }): JSX.Element {
  return (
    <>
      {dictation.micState === 'recording' || (dictation.modeOn && !dictation.modeStarting) ? (
        <LevelBar level={dictation.level} />
      ) : null}
      {dictation.modeOn ? (
        <div
          className="dictation-status"
          data-testid="dictation-mode-status"
          data-state={
            dictation.modeStarting
              ? 'starting'
              : dictation.modePending > 0
                ? 'transcribing'
                : 'recording'
          }
          role="status"
        >
          {dictation.modeStarting
            ? 'Starting…'
            : dictation.modePending > 0
              ? 'Dictating… sending'
              : 'Dictating…'}
        </div>
      ) : null}
    </>
  );
}
