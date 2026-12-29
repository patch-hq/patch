import type { JSX } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { insertDictation, useChatStore } from '@patch/client';
import { editAroundDictation } from '../../lib/dictationInsert.js';
import { isSubmitChord } from '../../lib/submitChord.js';
import { MicButton } from '../composer/MicButton.js';
import { useDictation, type DictationSeams } from '../composer/useDictation.js';

/** A dictation running into a question's answer. */
export interface AnswerDictation {
  partial: string;
  /** End it and send the answer once its words have landed. */
  requestSend(): void;
}

/**
 * The free-text answer to a question: `↵` is a newline and `⌘↵` sends, the
 * inverse of the composer, because a long answer is the normal case here
 * (spec/14 § Main chat panel — Question prompts). It dictates as the message
 * editor does: closing the box ends the dictation.
 */
export function OtherAnswerInput({
  chatId,
  question,
  value,
  onChange,
  onSend,
  onDictating,
  seams = {},
}: {
  chatId: string;
  question: string;
  value: string;
  onChange(text: string): void;
  /** Send `text` as this question's answer; false when there is nothing to send. */
  onSend(text: string): boolean;
  onDictating(dictation: AnswerDictation | null): void;
  seams?: DictationSeams;
}): JSX.Element {
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const [caret, setCaret] = useState(value.length);
  const cursorPosRef = useRef<number | null>(null);
  const pendingCursorRef = useRef<number | null>(null);
  const write = (next: string): void => {
    valueRef.current = next;
    onChange(next);
  };
  const dictation = useDictation({
    chatId,
    newChatDraftId: undefined,
    hostId,
    isEdit: true,
    voiceDisabled: false,
    resolveChatId: undefined,
    seams,
    formRef,
    inputRef,
    valueRef,
    setValue: (update) => write(typeof update === 'string' ? update : update(valueRef.current)),
    commitValue: (next) => {
      write(next);
      return true;
    },
    cursorPosRef,
    pendingCursorRef,
    submit: (text) => text.trim() !== '' && onSend(text),
  });
  const { micState, livePartial } = dictation;
  cursorPosRef.current = livePartial === '' ? null : caret;
  const shown = livePartial === '' ? value : insertDictation(value, caret, livePartial).text;

  useEffect(() => {
    onDictating(
      micState === 'idle' ? null : { partial: livePartial, requestSend: dictation.requestSend },
    );
  }, [micState, livePartial]);

  const closeRef = useRef(() => {});
  closeRef.current = () => {
    if (micState === 'idle') return;
    dictation.cancel();
    onDictating(null);
  };
  useEffect(() => () => closeRef.current(), []);

  // React moves the caret to the end when it rewrites the box: it stays where the words go.
  useLayoutEffect(() => {
    const at = pendingCursorRef.current ?? (livePartial === '' ? null : caret);
    pendingCursorRef.current = null;
    if (at === null) return;
    inputRef.current?.setSelectionRange(at, at);
    setCaret(at);
  }, [shown]);

  function syncCaret(el: HTMLTextAreaElement): void {
    const at = el.selectionStart;
    const width = shown.length - value.length;
    setCaret(at >= caret + width ? at - width : livePartial === '' ? at : Math.min(at, caret));
  }

  return (
    <>
      {dictation.notice ? (
        <div className="composer-dict-notice" role="status">
          {dictation.notice}
        </div>
      ) : null}
      <div className="composer-input-wrap question-other-field">
        <textarea
          ref={inputRef}
          className="question-other-input"
          data-testid="question-other-input"
          aria-label={`Other answer for ${question}`}
          rows={1}
          // Mounted by the click that chose `Other`, which is the click that starts typing.
          autoFocus
          readOnly={micState === 'transcribing'}
          value={shown}
          onChange={(e) => {
            const at = e.target.selectionStart;
            if (livePartial === '') {
              setCaret(at);
              onChange(e.target.value);
              return;
            }
            const edit = editAroundDictation(value, caret, livePartial, e.target.value, at);
            if (edit === null) return;
            setCaret(edit.caret);
            onChange(edit.text);
          }}
          onSelect={(e) => syncCaret(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && dictation.escape()) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (!isSubmitChord(e)) return;
            e.preventDefault();
            if (micState === 'idle') onSend(value);
            else dictation.requestSend();
          }}
        />
        <MicButton dictation={dictation} label="dictate answer" testId="question-other-mic" />
      </div>
    </>
  );
}
