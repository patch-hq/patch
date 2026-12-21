import React from 'react';
import { joinQuotes, splitQuotes } from '../../lib/composerQuotes';
import {
  getComposerDraft,
  setComposerDraft,
  useComposerDraftStore,
  useNewChatDraftStore,
} from '@patch/client';

/** A composer that edits a message already in the stream instead of composing one. */
export interface ComposerEdit {
  initial: string;
  onChange(text: string): void;
  onSave(text: string): void;
  onCancel(): void;
}

/** The store a draft key lives in: the new-chat drafts, or the per-chat drafts. */
function draftStore(isNewChatDraft: boolean) {
  if (isNewChatDraft) {
    const s = useNewChatDraftStore;
    return {
      read: (id: string): string => s.getState().drafts[id]?.text ?? '',
      write: (id: string, text: string): void => s.getState().update(id, { text }),
      isFocused: (id: string): boolean => s.getState().isFocused(id),
      setFocused: (id: string, f: boolean): string | undefined => s.getState().setFocused(id, f),
      subscribe: (cb: () => void) => s.subscribe(cb),
      pushed: (_id: string): { text: string; n: number } | undefined => undefined,
    };
  }
  const s = useComposerDraftStore;
  return {
    read: (id: string): string => getComposerDraft(id),
    write: setComposerDraft,
    isFocused: (id: string): boolean => s.getState().isFocused(id),
    setFocused: (id: string, f: boolean): string | undefined => s.getState().setFocused(id, f),
    subscribe: (cb: () => void) => s.subscribe(cb),
    pushed: (id: string): { text: string; n: number } | undefined => s.getState().external[id],
  };
}

/**
 * The composer's text and its caret. Everything that changes the draft goes
 * through `updateDraft`, which persists synchronously: an effect keyed on the
 * draft would write chat A's text onto chat B when the composer is reused.
 * An editor owns its text; nothing it types reaches the chat's stored draft.
 */
export function useComposerDraft({
  chatId,
  isNewChatDraft,
  edit,
}: {
  chatId: string;
  isNewChatDraft: boolean;
  edit: ComposerEdit | undefined;
}) {
  const store = draftStore(isNewChatDraft);
  const editRef = React.useRef(edit);
  editRef.current = edit;
  const [draft, setDraft] = React.useState(() => (edit ? edit.initial : store.read(chatId)));
  const draftRef = React.useRef(draft);
  draftRef.current = draft;
  const { quotes, body } = React.useMemo(() => splitQuotes(draft), [draft]);

  const updateDraft = React.useCallback(
    (next: string | ((cur: string) => string)): void => {
      const value = typeof next === 'function' ? next(draftRef.current) : next;
      draftRef.current = value;
      setDraft(value);
      if (editRef.current) editRef.current.onChange(value);
      else store.write(chatId, value);
    },
    [chatId, isNewChatDraft],
  );

  // Re-seed when the composer is reused for another chat. Never writes.
  React.useEffect(() => {
    if (editRef.current) return;
    const stored = store.read(chatId);
    draftRef.current = stored;
    setDraft(stored);
  }, [chatId]);

  // Text put into this draft from outside (a queued-message edit that lost the
  // race) shows up unless the user is typing: a focused composer is never
  // overwritten under the cursor. Imperative, because a hook selector would
  // re-render on the echo of every keystroke's own write.
  React.useEffect(() => {
    if (editRef.current) return;
    let seen = store.pushed(chatId)?.n ?? 0;
    const apply = (): void => {
      // Text pushed in while typing, such as a clear because the draft was sent elsewhere, shows even under the cursor.
      const pushed = store.pushed(chatId);
      if (pushed && pushed.n !== seen) {
        seen = pushed.n;
        draftRef.current = pushed.text;
        setDraft(pushed.text);
        return;
      }
      const stored = store.read(chatId);
      if (stored === draftRef.current || store.isFocused(chatId)) return;
      draftRef.current = stored;
      setDraft(stored);
    };
    apply();
    return store.subscribe(apply);
  }, [chatId]);

  // The caret is paired with the text it was measured against: a render can
  // briefly see the new text with the old position, so a stale pairing reads
  // as "end of the text".
  const [cursorState, setCursorState] = React.useState({ text: '', pos: 0, end: 0 });
  const cursorPos = cursorState.text === body ? cursorState.pos : body.length;
  const selecting = cursorState.text === body && cursorState.end !== cursorState.pos;
  const selectionRef = React.useRef({ start: 0, end: 0 });
  const pendingCursorRef = React.useRef<number | null>(null);
  const [forcedSelection, setForcedSelection] = React.useState<{
    start: number;
    end: number;
  } | null>(null);
  // The input is told where the caret goes as a controlled `selection`: setNativeProps
  // raced the native text update on Android and left the caret at the start.
  const commitCaret = (pos: number): void => {
    setForcedSelection({ start: pos, end: pos });
    setCursorState({ text: body, pos, end: pos });
    selectionRef.current = { start: pos, end: pos };
  };
  // A caret position tied to new text can only be applied once the input holds that
  // text, so it goes in one commit later.
  React.useEffect(() => {
    const pos = pendingCursorRef.current;
    if (pos === null) return;
    pendingCursorRef.current = null;
    commitCaret(pos);
  }, [body]);

  return {
    draft,
    draftRef,
    quotes,
    body,
    updateDraft,
    /** Replace the body, keeping the quotes. */
    setBody: (text: string): void => updateDraft(joinQuotes(quotes, text)),
    cursorPos,
    /** A range is selected, so there is no caret for a `/` token to end at. */
    selecting,
    /** The selection as the input last reported it, which Backspace reads before any render has caught up. */
    selectionRef,
    forcedSelection,
    /** Put the caret at `pos` in the text as it is now. */
    moveCaret: commitCaret,
    /** Put the caret at `pos` once the text it refers to has landed. */
    placeCaret: (pos: number): void => {
      pendingCursorRef.current = pos;
    },
    /** Typing lands the caret at the end of what was typed. */
    typed: (text: string): void => {
      updateDraft(joinQuotes(quotes, text));
      setCursorState({ text, pos: text.length, end: text.length });
      selectionRef.current = { start: text.length, end: text.length };
      setForcedSelection(null);
    },
    selectionChanged: (start: number, end: number): void => {
      setCursorState({ text: body, pos: start, end });
      selectionRef.current = { start, end };
      setForcedSelection(null);
    },
    focused: (): void => {
      if (!edit) store.setFocused(chatId, true);
    },
    /** Losing focus takes any draft that arrived from another surface meanwhile. */
    blurred: (): void => {
      if (edit) return;
      const applied = store.setFocused(chatId, false);
      if (applied !== undefined) updateDraft(applied);
    },
  };
}

export type ComposerDraft = ReturnType<typeof useComposerDraft>;
