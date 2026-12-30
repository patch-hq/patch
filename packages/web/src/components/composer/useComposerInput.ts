import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { joinThread, splitThread } from '../../lib/composerQuotes.js';
import { focusIsClaimed } from '../../lib/focusClaim.js';
import { focusedTab } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useVoiceStore } from '../../stores/voiceStore.js';
import { useComposerAttachments } from './useComposerAttachments.js';
import { useDictation, type DictationSeams } from './useDictation.js';
import { useDraftText, type DraftTextOptions } from './useDraftText.js';
import { useFileMenu } from './FileMenu.js';
import { useJobMenu } from './JobMenu.js';
import { useMicMenu } from './MicMenu.js';
import type { SubmitOptions } from './useSendPipeline.js';
import { useSkillMenu } from './useSkillMenu.js';
import { openPath } from '../../lib/open.js';
import { insertDictation } from '@patch/client';

export type SubmitFn = (text: string, flags?: SubmitOptions) => boolean;

/** Must match the CSS `max-height: 25vh` on `.composer-input`. */
const MAX_INPUT_HEIGHT_FRACTION = 0.25;
const maxInputHeight = (): number => Math.round(window.innerHeight * MAX_INPUT_HEIGHT_FRACTION);

interface Options extends DictationSeams {
  chatId: string;
  newChatDraftId: string | undefined;
  hostId: string | null;
  folder: string;
  /** The model the chat's skills and credentials are read for. */
  accountModel: string | null | undefined;
  selectedModel: string | undefined;
  edit: DraftTextOptions['edit'];
  editingTurn: DraftTextOptions['editingTurn'];
  voiceDisabled: boolean;
  offline: boolean;
  running: boolean;
  autoFocus: boolean;
  resolveChatId: (() => Promise<string | null>) | undefined;
  /** Filled in by the owner once its send is built; dictation sends through it. */
  submitRef: MutableRefObject<SubmitFn | null>;
}

export type ComposerInput = ReturnType<typeof useComposerInput>;

/** The state behind a composer's text box: draft text, caret, dictation, `/`, `#` and `@` menus, attachments and focus. Shared by the main composer and the message editor. */
export function useComposerInput({
  chatId,
  newChatDraftId,
  hostId,
  folder,
  accountModel,
  selectedModel,
  edit,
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
}: Options) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // spec/14 § Composer — quotes: the `> ` blocks of the draft, and the replies
  // typed under them, are drawn above the textarea inside the input; the
  // textarea (with its caret, `/` menu and chips) works on the last reply, the
  // `body`, only.
  const draftText = useDraftText({ chatId, newChatDraftId, inputRef, edit, editingTurn });
  const { value, setValue, commitValue, valueRef, thread, body, setBody, setThread } = draftText;
  const [cursorPos, setCursorPos] = useState(0);
  const cursorPosRef = useRef<number | null>(null);
  const pendingCursorRef = useRef<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const dictation = useDictation({
    chatId,
    newChatDraftId,
    hostId,
    isEdit: !!edit,
    voiceDisabled,
    resolveChatId,
    seams: { recorderFactory, transcribeClip, previewFactory, dictationModeFactory },
    formRef,
    inputRef,
    valueRef,
    setValue,
    commitValue,
    cursorPosRef,
    pendingCursorRef,
    submit: (text, dictated = false) => submitRef.current!(text, { dictated }),
  });
  const { micState, livePartial, noteActive } = dictation;
  cursorPosRef.current = livePartial === '' ? null : cursorPos;
  const shownBody = livePartial === '' ? body : insertDictation(body, cursorPos, livePartial).text;
  const heldCaretRef = useRef(false);
  function syncCursor(el: HTMLTextAreaElement): void {
    const at = el.selectionStart ?? 0;
    if (livePartial === '') {
      setCursorPos(at);
      return;
    }
    // Live words are drawn in the box: a caret past them is mapped back to
    // draft coordinates, and one inside them is the point they start at.
    const width = shownBody.length - body.length;
    setCursorPos(at >= cursorPos + width ? at - width : Math.min(at, cursorPos));
  }
  // A completion/backspace-chip-removal computes the new caret position
  // itself, but can only apply it once the DOM textarea actually holds the
  // new value — set here and consumed by the layout effect below, right
  // after `value` commits.
  // The textarea is driven from `body` by hand rather than via React's `value`
  // prop: a controlled textarea has React rewrite `defaultValue` (a childList
  // mutation) after every keystroke, which makes Chromium end the undo group,
  // so ⌘Z stepped back one character at a time. Only assign when the DOM
  // differs, so typing never touches the value and the undo stack survives.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el && el.value !== shownBody) {
      // Assigning `value` throws the caret to the end. While dictation words
      // are being drawn in (and on the render that removes them) the caret
      // stays where the words go.
      const held = livePartial !== '' || heldCaretRef.current;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      el.value = shownBody;
      if (livePartial !== '') {
        // The live words sit at the draft caret; the caret stays just before them.
        const at = Math.min(cursorPos, shownBody.length);
        el.setSelectionRange(at, at);
      } else if (held)
        el.setSelectionRange(Math.min(start, shownBody.length), Math.min(end, shownBody.length));
    }
    heldCaretRef.current = livePartial !== '';
  }, [shownBody]);
  useLayoutEffect(() => {
    const pos = pendingCursorRef.current;
    if (pos === null) return;
    pendingCursorRef.current = null;
    const el = inputRef.current;
    el?.setSelectionRange(pos, pos);
    // Keep the caret in view: a caret at the very end is the common case for
    // long dictation, and the browser does not always scroll to it.
    if (el && pos >= el.value.length) el.scrollTop = el.scrollHeight;
    setCursorPos(pos);
  }, [value]);

  // The dictation preview and chip mirror paint the text over a transparent
  // textarea, so they must scroll with it and wrap at the same width: once the
  // textarea scrolls past its cap it gains a scrollbar (narrower text column),
  // and the mirrors, which never scroll, would clip the text and wrap it
  // differently from the caret.
  function syncMirrors(el: HTMLTextAreaElement): void {
    const wrap = el.parentElement;
    if (!wrap) return;
    const bar = el.offsetWidth - el.clientWidth - 2; // 2 = left+right border
    const pad = parseFloat(getComputedStyle(el).paddingRight) || 0;
    wrap
      .querySelectorAll<HTMLElement>('.composer-live-preview, .composer-chip-mirror')
      .forEach((m) => {
        m.style.paddingRight = `${pad + Math.max(0, bar)}px`;
        m.scrollTop = el.scrollTop;
      });
  }

  const att = useComposerAttachments({
    chatId,
    newChatDraftId,
    isNewChat: resolveChatId !== undefined,
    selectedModel,
    isEdit: !!edit,
  });

  // Menu picks write back into the draft and park the caret; every menu shares it.
  function applyBody(text: string, cursor: number): void {
    setBody(text);
    pendingCursorRef.current = cursor;
    inputRef.current?.focus();
  }
  const skills = useSkillMenu({
    body,
    cursorPos,
    folder: folder ?? '',
    hostId,
    model: accountModel,
    formRef,
    applyBody,
  });
  const jobs = useJobMenu({ body, cursorPos, formRef, applyBody });
  const { chipTokens } = skills;
  const files = useFileMenu({
    body,
    cursorPos,
    chips: chipTokens,
    hostId,
    folder: folder ?? '',
    formRef,
    applyBody,
  });
  function reopenMenus(): void {
    skills.reopen();
    jobs.reopen();
    files.reopen();
  }

  const composerRestore = useVoiceStore((s) => s.composerRestore);
  useEffect(() => {
    if (composerRestore === null || composerRestore.chatId !== chatId) return;
    const owed = composerRestore.text;
    useVoiceStore.getState().clearComposerRestore();
    setValue((cur) => {
      const { thread: t, body: b } = splitThread(cur);
      return joinThread(t, b.trim().length > 0 ? `${owed.trimEnd()} ${b.trimStart()}` : owed);
    });
  }, [composerRestore, chatId]);
  const showLivePreview = micState !== 'idle' || livePartial !== '';
  const [dictCap, setDictCap] = useState<number | null>(null);
  useEffect(() => {
    if (micState === 'idle') setDictCap(null);
  }, [micState]);
  function dragGrip(e: React.PointerEvent<HTMLDivElement>): void {
    const el = inputRef.current;
    if (!el) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = el.offsetHeight;
    const move = (ev: PointerEvent): void => {
      const h = startH + (startY - ev.clientY);
      setDictCap(Math.max(40, Math.min(Math.round(window.innerHeight * 0.6), Math.round(h))));
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const scrollTop = el.scrollTop;
    el.style.height = 'auto';
    const border = el.offsetHeight - el.clientHeight;
    const mirror = el.parentElement?.querySelector<HTMLElement>(
      '.composer-live-preview, .composer-chip-mirror',
    );
    const contentHeight = Math.max(el.scrollHeight, mirror?.scrollHeight ?? 0) + border;
    const cap = dictCap ?? maxInputHeight();
    el.style.height = `${dictCap !== null ? cap : Math.min(contentHeight, cap)}px`;
    el.style.overflowY = contentHeight > cap ? 'auto' : 'hidden';
    el.scrollTop = scrollTop;
    if (livePartial !== '' && cursorPos >= body.length) {
      el.scrollTop = Math.max(el.scrollHeight, mirror?.scrollHeight ?? 0);
    }
    syncMirrors(el);
  }, [value, shownBody, showLivePreview, livePartial, dictCap]);
  const showChipMirror = !showLivePreview && chipTokens.length > 0;
  useLayoutEffect(() => {
    if (inputRef.current) syncMirrors(inputRef.current);
  }, [value, showLivePreview, showChipMirror]);
  const suppressPlaceholder = showLivePreview || noteActive || micState !== 'idle';

  const autoFocusedRef = useRef(false);
  useEffect(() => {
    if (!autoFocus || offline) return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
      return;
    if (autoFocusedRef.current) return;
    if (focusIsClaimed()) return;
    // A composer that mounts late in a pane the user has since left must not pull focus back.
    // Asked of the layout, which knows before the page is redrawn.
    const pane = inputRef.current?.closest<HTMLElement>('.pane-view');
    if (pane && pane.dataset['tab'] !== focusedTab(useLayoutStore.getState()).id) return;
    inputRef.current?.focus();
    autoFocusedRef.current = true;
  }, [autoFocus, offline]);

  const wasRunningRef = useRef(running);
  useEffect(() => {
    if (wasRunningRef.current && !running && !offline && !focusIsClaimed()) {
      inputRef.current?.focus();
    }
    wasRunningRef.current = running;
  }, [running, offline]);

  const micMenu = useMicMenu({
    keepDictating: dictation.keepDictating,
    openSettings: () => openPath('/settings/dictation'),
  });

  return {
    inputRef,
    formRef,
    draftText,
    value,
    setValue,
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
    files,
    reopenMenus,
    hostId,
    folder,
    micMenu,
    showChipMirror,
    showLivePreview,
    suppressPlaceholder,
  };
}
