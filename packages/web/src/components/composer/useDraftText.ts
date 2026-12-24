import { useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { flushSync } from 'react-dom';
import { joinThread, splitThread, type ThreadItem } from '../../lib/composerQuotes.js';
import { readDraftText, writeDraftText } from '../../lib/composerDraftText.js';
import { useComposerDraftStore } from '@patch/client';

export interface DraftTextOptions {
  chatId: string;
  newChatDraftId: string | undefined;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** A message editor: its text is its own, never the chat's draft. */
  edit: { initialText: string; onChange?(text: string): void } | undefined;
  /** The main composer showing an earlier turn's text: the chat's draft stays untouched. */
  editingTurn: { text: string; n: number } | undefined;
}

/**
 * The composer text. The draft store owns it; `value` is its on-screen copy, kept locally because
 * a whitespace-only value is not a stored draft yet must stay in the box.
 */
export function useDraftText({
  chatId,
  newChatDraftId,
  inputRef,
  edit,
  editingTurn,
}: DraftTextOptions) {
  const key = { chatId, newChatDraftId };
  const [value, setValue] = useState(() => (edit ? edit.initialText : readDraftText(key)));
  const valueRef = useRef(value);
  valueRef.current = value;
  const editRef = useRef(edit);
  editRef.current = edit;
  const turnEditRef = useRef(editingTurn);
  turnEditRef.current = editingTurn;
  const { thread, body } = useMemo(() => splitThread(value), [value]);

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (editRef.current) editRef.current.onChange?.(value);
    else if (!turnEditRef.current) writeDraftText({ chatId, newChatDraftId }, value);
  }, [value]);

  const liveDraft = !edit && newChatDraftId === undefined;
  useEffect(() => {
    if (!liveDraft) return;
    const apply = (): void => {
      if (turnEditRef.current) return;
      if (useComposerDraftStore.getState().isFocused(chatId)) return;
      const next = useComposerDraftStore.getState().get(chatId);
      if (next !== valueRef.current) setValue(next);
    };
    apply();
    let last = useComposerDraftStore.getState().get(chatId);
    let seen = useComposerDraftStore.getState().external[chatId]?.n ?? 0;
    return useComposerDraftStore.subscribe((st) => {
      const pushed = st.external[chatId];
      if (pushed && pushed.n !== seen) {
        seen = pushed.n;
        last = st.drafts[chatId] ?? '';
        if (turnEditRef.current) return;
        setValue(pushed.text);
        inputRef.current?.focus();
        return;
      }
      const next = st.drafts[chatId] ?? '';
      if (next === last) return;
      last = next;
      apply();
    });
  }, [chatId, liveDraft]);

  useEffect(() => {
    if (!editingTurn) return;
    setValue(editingTurn.text);
    inputRef.current?.focus();
  }, [editingTurn?.n]);
  const wasEditingTurn = useRef(!!editingTurn);
  useEffect(() => {
    if (wasEditingTurn.current && !editingTurn) setValue(readDraftText(key));
    wasEditingTurn.current = !!editingTurn;
  }, [!!editingTurn]);

  /**
   * Put `next` in the box and write it to the draft before returning, so words that are said to have landed are on
   * disk. False when the draft does not hold them. A message being edited has no draft: its words are the editor's.
   */
  function commitValue(next: string): boolean {
    flushSync(() => setValue(next));
    if (editRef.current || turnEditRef.current) return true;
    return readDraftText(key) === next;
  }

  return {
    value,
    setValue,
    commitValue,
    valueRef,
    thread,
    body,
    setBody: (text: string) => setValue(joinThread(thread, text)),
    setThread: (next: ThreadItem[]) => setValue(joinThread(next, body)),
    onFocus: () => {
      if (liveDraft) useComposerDraftStore.getState().setFocused(chatId, true);
    },
    onBlur: () => {
      if (!liveDraft) return;
      const applied = useComposerDraftStore.getState().setFocused(chatId, false);
      if (applied !== undefined) setValue(applied);
    },
  };
}
