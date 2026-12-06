import { Link } from 'react-router-dom';
import { DateTimeField } from './DateTimeField.js';
import { LONG_PASTE_CHARS, pastedTextName } from '../lib/pastedText';
import { editAroundDictation, insertDictation } from '../lib/dictationInsert.js';
import type { JSX, Ref } from 'react';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ContextRing } from './ContextRing.js';
import { useCompactActions } from '../lib/composerActionsLayout.js';
import { ChatModelControl } from './ChatModelControl.js';
import {
  Mic,
  Settings,
  ListPlus,
  Send,
  Square,
  Paperclip,
  PenLine,
  FileText,
  Pencil,
  Clock,
  Zap,
  Plus,
  SquareSlash,
} from 'lucide-react';
import { EffortControl } from './EffortControl.js';
import { CloseIcon } from './icons.js';
import { joinThread, splitThread } from '../lib/composerQuotes.js';
import { ImageAnnotator } from './ImageAnnotator.js';
import { ImageLightbox } from './ImageLightbox.js';
import { dragHasFiles, filesFromDataTransfer } from '../lib/dropFiles.js';
import { focusIsClaimed } from '../lib/focusClaim.js';
import { CallControls } from './composer/CallControls.js';
import { PermissionControl } from './composer/PermissionControl.js';
import { SkillMenu } from './composer/SkillMenu.js';
import { JobMenu, useJobMenu } from './composer/JobMenu.js';
import { ChipMirror } from './composer/ChipMirror.js';
import { useSkillMenu } from './composer/useSkillMenu.js';
import type { AttachmentRef } from '@patch/wire';
import { backendIdForModel, accountServesModel, sendLabel, errorCopy } from '@patch/wire';
import { useDictationReady } from '../lib/useDictationReady.js';
import { hostOutage } from '../lib/usage.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { providerConnectedForModel, usePreferencesStore } from '../stores/preferencesStore.js';
import { ownDictationEngine } from '../lib/ownDictation.js';
import { openFeatureSetup } from '../lib/featureSetup.js';
import { CONNECT_PATH, providerNameForModel } from './ClaudeDisconnectedBanner.js';
import { useUiStore } from '../stores/uiStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useDraftStore } from '../stores/draftStore.js';
import {
  useComposerAttachmentStore,
  waitForAttachmentUpload,
  NO_ATTACHMENTS,
  landedKey,
  type AttachmentTarget,
  type DraftAttachment,
} from '../stores/composerAttachmentStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { sendVoiceNote, cancelVoiceNote, TAP_THRESHOLD_MS } from '../lib/voiceController.js';
import {
  startRecording,
  type VoiceRecording,
  type VoiceRecorderDeps,
} from '../lib/voiceRecorder.js';
import {
  startDictationPreview,
  type DictationPreview,
  type DictationPreviewCallbacks,
} from '../lib/dictationPreview.js';
import {
  landLateWords,
  registerComposerMic,
  registerComposerReveal,
  registerLateWords,
} from '../lib/composerMic.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import {
  listMics,
  loadMicDeviceId,
  saveMicDeviceId,
  systemDefaultMicName,
  type MicDevice,
} from '../lib/micDevice.js';
import { startDictationMode, type DictationMode } from '../lib/dictationMode.js';
import { startLocalDictationPreview } from '../lib/localDictationPreview.js';
import { smoothLevel } from '../lib/smoothLevel.js';
import { LevelBar } from './LevelBar.js';
import type { OutgoingFile } from '../lib/sendQueue.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { chipEndingAt } from '../lib/skillToken.js';
import { isSubmitChord } from '../lib/submitChord.js';
import { shortcutLabel, shortcutTitle } from '../lib/shortcuts.js';
import { chordGlyphs } from '../lib/dictateChord.js';
import { api } from '../api/rest.js';

const ICON_SIZE = 18;

/** Must match the CSS `max-height: 25vh` on `.composer-input`. */
const MAX_INPUT_HEIGHT_FRACTION = 0.25;
const maxInputHeight = (): number => Math.round(window.innerHeight * MAX_INPUT_HEIGHT_FRACTION);

/** A separate `.catch` handler: stops an unhandled-rejection warning without hiding the rejection from whoever awaits `p`. */
function silenceUnlessAwaited(p: Promise<unknown>): void {
  p.catch(() => {});
}

export interface ComposerProps {
  chatId: string;
  /** The chat's host; null until a new chat has one, when no credential can be asserted. */
  hostId: string | null;
  selectedModel?: string;
  /** Sources the `/` skill menu. */
  folder?: string;
  /** Resolve `false` to say the send failed: the composer restores the text and files. */
  onSend(
    message: string,
    files?: OutgoingFile[],
    chatId?: string,
    opts?: { afterTurn?: boolean; interrupt?: boolean; dictated?: boolean },
  ): void | boolean | Promise<void | boolean>;
  /** Creates the real chat when `chatId` is the 'new' placeholder; null aborts. */
  resolveChatId?(): Promise<string | null>;
  onScheduleSend?(message: string, at: string): Promise<void>;
  /** Queue the input on the chat's task list instead of sending; resolve `false` to keep it. */
  onAddToTodo?(message: string, files: OutgoingFile[]): Promise<boolean>;
  /** Scopes attachments of a not-yet-created chat; defaults to `chatId`. */
  newChatDraftId?: string;
  onStartCall?(): void;
  onStartMeeting?(): void;
  onOpenVoiceSettings?(): void;
  onOpenDictationSettings?(): void;
  recorderFactory?(deps?: VoiceRecorderDeps): Promise<VoiceRecording>;
  transcribeClip?(clip: Blob): Promise<{ transcript: string }>;
  previewFactory?: typeof startDictationPreview;
  dictationModeFactory?: typeof startDictationMode;
  autoFocus?: boolean;
  initialValue?: string;
  onValueChange?(value: string): void;
  /** Appends `text` on its own line; each new `nonce` inserts once. */
  insert?: { text: string; nonce: number } | null;
  /** Replaces the input with `text`; each new `nonce` replaces once. */
  replace?: { text: string; nonce: number } | null;
  running?: boolean;
  onStop?(): void;
  /** A hook check is in flight: Send shows "Checking…". */
  checking?: boolean;
  checkingHookNames?: string[];
  placeholder?: string;
  /** Edits a sent message's text: no attachments, call, model or drafts; Cancel/Save replace Send. */
  edit?: { onSave(text: string): void; onCancel(): void; allowEmpty?: boolean };
  /** The main composer re-sending an earlier turn; sending forks from it. */
  editingTurn?: { onCancel(): void };
}

export interface ComposerHandle {
  attachFiles(files: File[]): void;
  isDropBlocked(): boolean;
}

export const Composer = forwardRef(function Composer(
  {
    chatId,
    hostId,
    folder,
    onSend,
    selectedModel,
    resolveChatId,
    onScheduleSend,
    onAddToTodo,
    newChatDraftId,
    onStartCall,
    onStartMeeting,
    onOpenVoiceSettings,
    onOpenDictationSettings,
    recorderFactory,
    transcribeClip,
    previewFactory,
    dictationModeFactory,
    autoFocus = false,
    initialValue,
    onValueChange,
    insert,
    replace,
    running = false,
    onStop,
    checking = false,
    checkingHookNames,
    placeholder: placeholderText = 'Type a message',
    edit,
    editingTurn,
  }: ComposerProps,
  ref: Ref<ComposerHandle>,
): JSX.Element {
  const connection = usePresenceStore((s) => s.connection);
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const offline = connection !== 'connected';
  const storedModel = useChatStore((s) => s.chats[chatId]?.model);
  const storedStatus = useChatStore((s) => s.chats[chatId]?.chatStatus);
  const accountModel = selectedModel ?? storedModel;
  const claudeDisconnected =
    usePreferencesStore((s) => providerConnectedForModel(s.shared, accountModel)) === false;
  const voiceDisabled = offline || !hostOnline;
  const { engine: computerDictationEngine, needsSetup: dictationNeedsSetup } = useDictationReady(
    hostId ?? undefined,
  );
  const linkOrCredentialBlocked = offline || claudeDisconnected;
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
  const sendBlocked = (offline && isNewChat) || claudeDisconnected;
  const [value, setValue] = useState(initialValue ?? '');
  const valueRef = useRef(value);
  valueRef.current = value;
  // spec/14 § Composer — quotes: the `> ` blocks of the draft, and the replies
  // typed under them, are drawn above the textarea inside the input; the
  // textarea (with its caret, `/` menu and chips) works on the last reply, the
  // `body`, only.
  const { thread, body } = useMemo(() => splitThread(value), [value]);
  const [livePartial, setLivePartial] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const cursorPosRef = useRef<number | null>(null);
  cursorPosRef.current = livePartial === '' ? null : cursorPos;
  const shownBody = livePartial === '' ? body : insertDictation(body, cursorPos, livePartial).text;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const heldCaretRef = useRef(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const compactActions = useCompactActions(actionsRef);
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
  const pendingCursorRef = useRef<number | null>(null);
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
  const onValueChangeRef = useRef(onValueChange);
  onValueChangeRef.current = onValueChange;
  const didMountValue = useRef(false);
  useEffect(() => {
    if (!didMountValue.current) {
      didMountValue.current = true;
      return;
    }
    onValueChangeRef.current?.(value);
  }, [value]);
  const seededOnMount = useRef(initialValue !== undefined);
  useEffect(() => {
    if (edit) return;
    const apply = (): void => {
      if (useComposerDraftStore.getState().focused[chatId]) return;
      const next = useComposerDraftStore.getState().drafts[chatId] ?? '';
      if (next === valueRef.current) return;
      setValue(next);
    };
    if (seededOnMount.current) seededOnMount.current = false;
    else apply();
    let last = useComposerDraftStore.getState().drafts[chatId] ?? '';
    let lastClears = useComposerDraftStore.getState().remoteClears[chatId] ?? 0;
    return useComposerDraftStore.subscribe((st) => {
      const clears = st.remoteClears[chatId] ?? 0;
      if (clears !== lastClears) {
        lastClears = clears;
        last = st.drafts[chatId] ?? '';
        setValue('');
        return;
      }
      const next = st.drafts[chatId] ?? '';
      if (next === last) return;
      last = next;
      apply();
    });
  }, [chatId, !!edit]);
  const insertNonce = insert?.nonce;
  const insertText = insert?.text;
  useEffect(() => {
    if (insertNonce === undefined || insertText === undefined) return;
    setValue((cur) => (cur.trim().length === 0 ? insertText : `${cur}\n${insertText}`));
    inputRef.current?.focus();
  }, [insertNonce, insertText]);
  const replaceNonce = replace?.nonce;
  const replaceText = replace?.text;
  useEffect(() => {
    if (replaceNonce === undefined || replaceText === undefined) return;
    setValue(replaceText);
    inputRef.current?.focus();
  }, [replaceNonce, replaceText]);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const pushError = useUiStore((s) => s.pushError);
  const dictateChord = useUiStore((s) => s.dictateChord);
  const attachmentDraftKey = resolveChatId ? (newChatDraftId ?? chatId) : chatId;
  const attachmentTarget: AttachmentTarget = resolveChatId
    ? { kind: 'new-chat-draft', draftId: attachmentDraftKey }
    : { kind: 'chat', chatId };
  const attachments = useComposerAttachmentStore(
    (s) => s.byKey[attachmentDraftKey] ?? NO_ATTACHMENTS,
  );
  const [sendingKeys, setSendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const sendingNow = new Set([...sendingKeys].map((k) => landedKey(attachmentDraftKey, k)));
  const visibleAttachments = attachments.filter(
    (a) => !sendingKeys.has(a.key) && !sendingNow.has(a.key),
  );
  const attachAction = useComposerAttachmentStore((s) => s.attach);
  const removeAttachmentAction = useComposerAttachmentStore((s) => s.remove);
  const retryAttachmentAction = useComposerAttachmentStore((s) => s.retry);
  const replaceAttachmentFileAction = useComposerAttachmentStore((s) => s.replaceFile);
  const detachAttachments = useComposerAttachmentStore((s) => s.detach);

  function releaseSent(pending: DraftAttachment[]): void {
    const removed = detachAttachments(
      attachmentDraftKey,
      pending.map((a) => a.key),
    );
    if (resolveChatId) return;
    const ready = removed.filter((a) => a.status === 'uploaded').map((a) => a.key);
    if (ready.length === 0) return;
    api.detachAttachments(chatId, ready).catch((err: Error) => {
      console.error('draft attachment release:', err.message);
    });
  }

  const [resolving, setResolving] = useState(false);

  const formRef = useRef<HTMLFormElement>(null);
  // Menu picks write back into the draft and park the caret; `/` and `#` menus share it.
  function applyBody(text: string, cursor: number): void {
    setValue(joinThread(thread, text));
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
  const { chipTokens, knownChipNames } = skills;

  function addFiles(files: FileList | File[]): void {
    const list = Array.from(files);
    if (list.length === 0) return;
    if (edit) {
      useUiStore
        .getState()
        .pushError(errorCopy.title('cantAttach'), { detail: 'Editing a message' });
      return;
    }
    attachAction(attachmentDraftKey, attachmentTarget, list);
  }

  const [dragDepth, setDragDepth] = useState(0);
  const dropDisabled = linkOrCredentialBlocked || resolving;
  function attachFiles(files: File[]): void {
    if (dropDisabled) return;
    addFiles(files);
  }
  useImperativeHandle(ref, () => ({ attachFiles, isDropBlocked: () => dropDisabled }), [
    dropDisabled,
  ]);
  function onDragEnter(e: React.DragEvent): void {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragDepth((d) => d + 1);
  }
  function onDragOver(e: React.DragEvent): void {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = dropDisabled ? 'none' : 'copy';
  }
  function onDragLeave(e: React.DragEvent): void {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragDepth((d) => Math.max(0, d - 1));
  }
  function onDrop(e: React.DragEvent): void {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragDepth(0);
    const dt = e.dataTransfer;
    void filesFromDataTransfer(dt).then((files) => attachFiles(files));
  }

  function removeAttachment(key: string): void {
    removeAttachmentAction(attachmentDraftKey, attachmentTarget, key);
  }

  const [annotating, setAnnotating] = useState<DraftAttachment | null>(null);
  const [sketching, setSketching] = useState(false);
  const [previewing, setPreviewing] = useState<DraftAttachment | null>(null);

  function replaceAttachmentFile(key: string, file: File): void {
    replaceAttachmentFileAction(attachmentDraftKey, attachmentTarget, key, file);
  }

  function onPaste(e: React.ClipboardEvent<HTMLTextAreaElement>): void {
    const items = e.clipboardData?.items;
    if (!items) return;
    const text = e.clipboardData.getData?.('text/plain') ?? '';
    if (!edit && text.length >= LONG_PASTE_CHARS) {
      e.preventDefault();
      addFiles([new File([text], pastedTextName(text), { type: 'text/markdown' })]);
      return;
    }
    const imgs: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imgs.push(f);
      }
    }
    if (imgs.length > 0) {
      e.preventDefault();
      addFiles(imgs);
    }
  }
  const noteActive = useVoiceStore((s) => s.note !== null);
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
  const pressAt = useRef<number | null>(null);
  const toggledOpen = useRef(false);
  const [micState, setMicState] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const recordingRef = useRef<VoiceRecording | null>(null);
  const previewRef = useRef<DictationPreview | null>(null);
  const lastPartialRef = useRef('');
  const sessionTokenRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const inViewRef = useRef(true);
  const dictationKey = newChatDraftId ?? chatId;
  function publishBegin(): void {
    const name = useChatStore.getState().chats[chatId]?.name;
    const token = useDictationSessionStore.getState().begin(
      {
        kind: 'composer',
        id: chatId,
        label: name === undefined ? 'New chat' : deriveChatTitle(name),
        ...(newChatDraftId !== undefined ? { draftId: newChatDraftId } : {}),
      },
      {
        stop: () => {
          toggledOpen.current = false;
          void commitRecording();
        },
        cancel: cancelRecording,
      },
    );
    sessionTokenRef.current = token;
    if (!inViewRef.current) useDictationSessionStore.getState().setVisible(token, false);
  }
  function publishEnd(): void {
    const token = sessionTokenRef.current;
    sessionTokenRef.current = null;
    if (token !== null) useDictationSessionStore.getState().end(token);
  }
  function landWithoutComposer(words: string): void {
    const target = useDictationSessionStore.getState().session?.target;
    const append = (cur: string): string =>
      cur.trim().length > 0 ? `${cur.trimEnd()} ${words}` : words;
    const lost = (why: string): void =>
      pushError(errorCopy.title('wordsNotKept'), { detail: `${why}: "${words}"` });
    if (edit) {
      lost('the message editor was closed');
      return;
    }
    if (target && target.draftId === undefined && target.id !== chatId) {
      const created = target.id;
      landLateWords(created, words, () => {
        const drafts = useComposerDraftStore.getState();
        drafts.setDraft(created, append(drafts.get(created)));
      });
      return;
    }
    if (newChatDraftId !== undefined) {
      landLateWords(dictationKey, words, () => {
        const draft = useDraftStore.getState().get(newChatDraftId);
        if (!draft) {
          lost('the new-chat draft is gone');
          return;
        }
        useDraftStore.getState().update(newChatDraftId, { text: append(draft.text) });
      });
      return;
    }
    landLateWords(dictationKey, words, () => {
      const drafts = useComposerDraftStore.getState();
      const cur = drafts.get(chatId);
      drafts.setDraft(chatId, append(cur.trim().length > 0 ? cur : valueRef.current));
    });
  }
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
  const hasContent = value.trim().length > 0 || attachments.length > 0 || micState !== 'idle';
  const [pendingSend, setPendingSend] = useState(false);
  useEffect(() => {
    if (running) setPendingSend(false);
  }, [running]);
  useEffect(() => {
    if (!pendingSend) return;
    const t = setTimeout(() => setPendingSend(false), 10_000);
    return () => clearTimeout(t);
  }, [pendingSend]);
  const showStop = !edit && (running || (pendingSend && !checking)) && !!onStop && !hasContent;
  const sendEndsLabel = sendLabel(storedStatus, hasContent);
  const recPrepareRef = useRef<Promise<void> | null>(null);
  const sendAfterDictationRef = useRef(false);
  const recGenRef = useRef(0);

  function endPreview(): void {
    stopPreview();
    setLivePartial('');
  }
  function stopPreview(): void {
    previewRef.current?.stop();
    previewRef.current = null;
  }

  function startLivePreview(rec: VoiceRecording, gen: number, previewChatId: string): void {
    try {
      const engine = ownDictationEngine(usePreferencesStore.getState().preferences);
      const openPreview =
        previewFactory ?? (engine === 'local' ? startLocalDictationPreview : startDictationPreview);
      previewRef.current = openPreview(previewChatId, {
        onPartial: (text: string) => {
          if (gen !== recGenRef.current) return;
          lastPartialRef.current = text;
          setLivePartial(text);
          if (sessionTokenRef.current !== null)
            useDictationSessionStore.getState().setPartial(sessionTokenRef.current, text);
        },
        onPreviewError: (message: string) => {
          pushError(errorCopy.title('liveTranscriptOff'), { detail: message });
        },
      });
      rec.onPcm((pcm) => previewRef.current?.push(pcm));
    } catch (e) {
      previewRef.current = null;
      pushError(errorCopy.title('liveTranscriptOff'), { detail: (e as Error).message });
    }
  }

  async function beginRecording(): Promise<void> {
    const gen = ++recGenRef.current;
    setMicState('recording');
    setLivePartial('');
    lastPartialRef.current = '';
    publishBegin();
    const factory = recorderFactory ?? startRecording;
    recPrepareRef.current = (async () => {
      try {
        const [rec, previewChatId] = await Promise.all([
          factory(),
          resolveChatId ? resolveChatId() : Promise.resolve(chatId),
        ]);
        if (gen !== recGenRef.current) {
          rec.cancel();
          return;
        }
        if (previewChatId === null) {
          rec.cancel();
          setMicState('idle');
          publishEnd();
          return;
        }
        recordingRef.current = rec;
        rec.onLevel(feedMicLevel);
        startLivePreview(rec, gen, previewChatId);
      } catch (e) {
        if (gen !== recGenRef.current) return;
        recordingRef.current = null;
        endPreview();
        setMicState('idle');
        publishEnd();
        pushError(errorCopy.title('recordingFailed'), { detail: (e as Error).message });
      }
    })();
    await recPrepareRef.current;
  }

  async function commitRecording(): Promise<void> {
    const prep = recPrepareRef.current;
    if (prep) await prep.catch(() => undefined);
    const rec = recordingRef.current;
    recordingRef.current = null;
    recGenRef.current++; // invalidate any still-in-flight prepare
    const computerEngine = ownDictationEngine(usePreferencesStore.getState().preferences);
    const streaming =
      computerEngine === 'deepgram' ||
      computerEngine === 'elevenlabs' ||
      computerEngine === 'host' ||
      computerEngine === 'local';
    const livePreview = streaming ? previewRef.current : null;
    if (livePreview) previewRef.current = null;
    else stopPreview();
    if (!rec) {
      livePreview?.stop();
      setLivePartial('');
      setMicState('idle');
      publishEnd();
      pushError(errorCopy.title('nothingRecorded'), { detail: 'Hold a beat longer' });
      return;
    }
    setMicState('transcribing');
    if (sessionTokenRef.current !== null)
      useDictationSessionStore.getState().setPhase(sessionTokenRef.current, 'transcribing');
    try {
      const clip = await rec.stop();
      let transcript: string;
      if (streaming) {
        if (!livePreview) throw new Error('the live dictation never opened');
        try {
          transcript = await livePreview.finish();
        } finally {
          livePreview.stop();
        }
      } else {
        const doTranscribe = transcribeClip ?? ((c: Blob) => api.voiceTranscribe(c));
        ({ transcript } = await doTranscribe(clip));
      }
      const t = transcript.trim();
      if (!mountedRef.current) {
        sendAfterDictationRef.current = false;
        if (t) landWithoutComposer(t);
        else pushError(errorCopy.title('nothingHeard'));
        return;
      }
      const cur = valueRef.current;
      const el = inputRef.current;
      const landed = insertDictation(
        cur,
        cursorPosRef.current ?? el?.selectionStart ?? cur.length,
        t,
      );
      const next = landed.text;
      const send = sendAfterDictationRef.current;
      sendAfterDictationRef.current = false;
      if (send) {
        if (!submitRef.current(next)) {
          setValue(next);
          pushError(t ? errorCopy.title('notSent') : errorCopy.title('nothingHeard'));
        }
      } else {
        if (t) {
          pendingCursorRef.current = landed.caret;
          setValue(next);
        }
        inputRef.current?.focus();
      }
    } catch (e) {
      sendAfterDictationRef.current = false;
      const heard = lastPartialRef.current.trim();
      if (heard && !mountedRef.current) landWithoutComposer(heard);
      else if (heard) {
        const cur = valueRef.current;
        setValue(cur.trim().length > 0 ? `${cur.trimEnd()} ${heard}` : heard);
        inputRef.current?.focus();
      }
      pushError(errorCopy.failed('transcription'), { detail: (e as Error).message });
    } finally {
      lastPartialRef.current = '';
      setLivePartial('');
      setMicState('idle');
      publishEnd();
    }
  }

  function cancelRecording(): void {
    sendAfterDictationRef.current = false;
    toggledOpen.current = false;
    recGenRef.current++;
    recordingRef.current?.cancel();
    recordingRef.current = null;
    endPreview();
    setMicState('idle');
    publishEnd();
  }

  const [dictModeOn, setDictModeOn] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micLevelRef = useRef(0);
  function feedMicLevel(raw: number): void {
    micLevelRef.current = smoothLevel(micLevelRef.current, raw);
    setMicLevel(micLevelRef.current);
  }
  const [dictPending, setDictPending] = useState(0);
  const dictModeRef = useRef<DictationMode | null>(null);
  function stopDictationMode(discard = false): void {
    const mode = dictModeRef.current;
    dictModeRef.current = null;
    if (discard) mode?.cancel();
    else mode?.stop();
    setLivePartial('');
    setDictModeOn(false);
    if (discard) setDictPending(0);
  }
  function startDictMode(): void {
    if (voiceDisabled || noteActive || micState !== 'idle') return;
    if (dictationNeedsSetup) {
      openFeatureSetup('dictation', { hostId: hostId ?? undefined });
      return;
    }
    if (dictModeRef.current) {
      stopDictationMode();
      return;
    }
    if (computerDictationEngine === 'local') {
      pushError(errorCopy.title('keepDictatingOff'), {
        detail: 'Not available with Parakeet. Pick another engine in Settings → Dictation.',
      });
      return;
    }
    const factory = dictationModeFactory ?? startDictationMode;
    const prefs = usePreferencesStore.getState().preferences;
    const mode = factory(
      {
        transcribe: (c: Blob) => api.voiceTranscribe(c),
        ...(prefs.dictationTurnDetection ? { turnCheck: (c: Blob) => api.voiceTurnCheck(c) } : {}),
        segmenter: { silenceMs: prefs.dictationPauseSeconds * 1000 },
        openPreview: (pcb: DictationPreviewCallbacks) =>
          (previewFactory ?? startDictationPreview)(chatId, pcb),
      },
      {
        onPartial: (t: string) => setLivePartial(t),
        onText: (t: string) => {
          const cur = valueRef.current;
          const text = cur.trim().length > 0 ? `${cur.trimEnd()} ${t}` : t;
          if (!submitRef.current(text, false, false, true)) {
            setValue(text);
            pushError(errorCopy.title('notSent'));
          }
        },
        onBusy: (n: number) => setDictPending(n),
        onLevel: feedMicLevel,
        onError: (message: string) => pushError(errorCopy.failed('dictation'), { detail: message }),
      },
    );
    dictModeRef.current = mode;
    setDictModeOn(true);
    mode.ready.catch((e: Error) => {
      if (dictModeRef.current !== mode) return;
      dictModeRef.current = null;
      setDictModeOn(false);
      pushError(errorCopy.title('recordingFailed'), { detail: e.message });
    });
  }
  useEffect(() => () => stopDictationMode(true), [chatId]);

  function onMicDown(at: number): void {
    if (dictModeRef.current) {
      stopDictationMode();
      return;
    }
    if (voiceDisabled) return;
    if (dictationNeedsSetup) {
      openFeatureSetup('dictation', { hostId: hostId ?? undefined });
      return;
    }
    if (noteActive) {
      toggledOpen.current = false;
      sendVoiceNote();
      return;
    }
    if (toggledOpen.current) {
      toggledOpen.current = false;
      void commitRecording();
      return;
    }
    const other = useDictationSessionStore.getState().session;
    if (other && other.token !== sessionTokenRef.current) {
      if (other.phase === 'listening') other.controls.stop();
      else
        pushError(errorCopy.title('dictationBusy'), {
          detail: 'The last dictation is still being read',
        });
      return;
    }
    pressAt.current = at;
    void beginRecording();
  }
  function onMicUp(at: number): void {
    if (pressAt.current === null) return;
    const held = at - pressAt.current;
    pressAt.current = null;
    if (held < TAP_THRESHOLD_MS) {
      toggledOpen.current = true;
      return;
    }
    void commitRecording();
  }

  const micHandlersRef = useRef({ down: onMicDown, up: onMicUp });
  micHandlersRef.current = { down: onMicDown, up: onMicUp };
  useEffect(() => {
    if (edit) return;
    return registerComposerMic(chatId, {
      down: (at) => micHandlersRef.current.down(at),
      up: (at) => micHandlersRef.current.up(at),
    });
  }, [chatId, !!edit]);

  useEffect(() => {
    if (edit) return;
    return registerLateWords(dictationKey, (words) => {
      setValue((cur) => (cur.trim().length > 0 ? `${cur.trimEnd()} ${words}` : words));
    });
  }, [dictationKey, !!edit]);
  useEffect(() => {
    if (edit) return;
    const form = formRef.current;
    if (!form) return;
    const key = dictationKey;
    const report = (visible: boolean): void => {
      inViewRef.current = visible;
      useDictationSessionStore.getState().setTargetVisible('composer', key, visible);
    };
    const io = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) report(last.isIntersecting);
    });
    io.observe(form);
    const unreveal = registerComposerReveal(key, () => {
      form.scrollIntoView({ block: 'nearest' });
      inputRef.current?.focus();
    });
    return () => {
      io.disconnect();
      unreveal();
      inViewRef.current = true;
      useDictationSessionStore.getState().setTargetVisible('composer', key, false);
    };
  }, [dictationKey, !!edit]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recordingRef.current === null) {
        previewRef.current?.stop();
        previewRef.current = null;
      }
    };
  }, []);

  // Deterministic auto-focus (spec/14 § Composer — opening a chat puts the
  // cursor in the composer; § New chat). The bare `autoFocus` attribute is
  // unreliable when the composer mounts before the WS hydrates the chat roster
  // — focus via effect once, on mount.
  // An editor was opened by a click, for the purpose of typing: it takes the
  // cursor unconditionally, caret at the end of the text.
  useEffect(() => {
    if (!edit) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const autoFocusedRef = useRef(false);
  useEffect(() => {
    if (!autoFocus || offline) return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
      return;
    if (autoFocusedRef.current) return;
    if (focusIsClaimed()) return;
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

  const sendMenu = useContextMenu();
  const micMenu = useContextMenu();
  const [mics, setMics] = useState<MicDevice[]>([]);
  const [micId, setMicId] = useState(loadMicDeviceId);
  const [defaultMicName, setDefaultMicName] = useState<string | null>(null);
  useEffect(() => {
    if (!micMenu.anchor) return;
    setMicId(loadMicDeviceId());
    const onErr = (err: Error): void =>
      useUiStore.getState().pushError(errorCopy.title('micListFailed'), { detail: err.message });
    listMics().then(setMics, onErr);
    systemDefaultMicName().then(setDefaultMicName, onErr);
  }, [micMenu.anchor]);
  const pickMic = (id: string): void => {
    saveMicDeviceId(id);
    setMicId(id);
  };
  const micMenuItems: ContextMenuItem[] = [
    {
      id: 'microphone',
      label: 'Microphone',
      icon: <Mic size={14} aria-hidden />,
      run: () => undefined,
      submenu: [
        { id: '', label: defaultMicName ? `System default (${defaultMicName})` : 'System default' },
        ...mics,
      ].map((m) => ({
        id: `mic-${m.id || 'default'}`,
        label: `${m.id === micId ? '✓ ' : ''}${m.label}`,
        icon: <span aria-hidden />,
        run: () => pickMic(m.id),
      })),
    },
    {
      id: 'keep-dictating',
      label: 'Keep dictating',
      icon: <Mic size={14} aria-hidden />,
      run: () => startDictMode(),
    },
    ...(onOpenDictationSettings
      ? [
          {
            id: 'dictation-settings',
            label: 'Dictation settings',
            icon: <Settings size={14} aria-hidden />,
            run: onOpenDictationSettings,
          },
        ]
      : []),
  ];
  const addMenu = useContextMenu();
  // Opens the skill list without needing to know to type `/`: puts a `/` at
  // the caret (after a space if it would otherwise glue onto a word) and the
  // existing autocomplete takes over from there.
  function startSkill(): void {
    const at = Math.min(cursorPos, body.length);
    const glue = at > 0 && !/\s/.test(body.charAt(at - 1)) ? ' ' : '';
    setValue(joinThread(thread, `${body.slice(0, at)}${glue}/${body.slice(at)}`));
    pendingCursorRef.current = at + glue.length + 1;
    skills.reopen();
    inputRef.current?.focus();
  }
  const addMenuItems: ContextMenuItem[] = [
    {
      id: 'skill',
      label: 'Skill',
      icon: <SquareSlash size={14} aria-hidden />,
      run: startSkill,
    },
    {
      id: 'attach',
      label: 'File or image',
      icon: <Paperclip size={14} aria-hidden />,
      run: () => fileInputRef.current?.click(),
    },
    {
      id: 'sketch',
      label: 'Sketch',
      icon: <PenLine size={14} aria-hidden />,
      run: () => setSketching(true),
    },
  ];
  const [scheduling, setScheduling] = useState<{ at: string; error: string | null } | null>(null);

  function defaultScheduleAt(): string {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  }

  const sendMenuItems: ContextMenuItem[] = [
    ...(onScheduleSend && attachments.length === 0
      ? [
          {
            id: 'scheduled-send',
            label: 'Scheduled send',
            icon: <Clock size={ICON_SIZE} aria-hidden />,
            run: () => setScheduling({ at: defaultScheduleAt(), error: null }),
          },
        ]
      : []),
    {
      id: 'send-interrupt',
      label: 'Send, interrupt immediately',
      icon: <Zap size={ICON_SIZE} aria-hidden />,
      run: () => {
        submitRef.current(value, false, true);
      },
    },
    {
      id: 'send-after-finished',
      label: 'Send, wait until agent finished',
      icon: <Send size={ICON_SIZE} aria-hidden />,
      run: () => {
        submitRef.current(value, true);
      },
    },
    ...(onAddToTodo && chatId !== 'new' && micState === 'idle'
      ? [
          {
            id: 'add-to-todo',
            label: 'Add to todo list',
            icon: <ListPlus size={ICON_SIZE} aria-hidden />,
            run: () => {
              const text = value.trim();
              const held = attachments;
              if (!text && held.length === 0) return;
              const files = held.map((a) =>
                toOutgoingFile(a, a.status === 'uploading' ? waitForOwnUpload(a) : undefined),
              );
              void onAddToTodo(text, files).then((ok) => {
                if (ok === false) return;
                setValue('');
                if (held.length === 0) return;
                releaseSent(held);
              });
            },
          },
        ]
      : []),
  ];

  async function confirmSchedule(): Promise<void> {
    if (!scheduling || !onScheduleSend) return;
    const when = new Date(scheduling.at);
    if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
      setScheduling({ ...scheduling, error: 'Pick a time in the future' });
      return;
    }
    const text = value.trim();
    if (!text) return;
    try {
      await onScheduleSend(text, when.toISOString());
      setValue('');
      setScheduling(null);
    } catch (err) {
      setScheduling({ ...scheduling, error: (err as Error).message });
    }
  }

  function handleSubmit(interrupt = false): void {
    if (micState !== 'idle') {
      sendAfterDictationRef.current = true;
      if (micState === 'recording') {
        toggledOpen.current = false;
        pressAt.current = null;
        void commitRecording();
      }
      return;
    }
    submitText(value, false, interrupt);
  }

  function toOutgoingFile(a: DraftAttachment, refPromise?: Promise<AttachmentRef>): OutgoingFile {
    return {
      ...(a.file ? { file: a.file } : {}),
      name: a.name,
      kind: a.kind,
      ...(a.previewUrl ? { previewUrl: a.previewUrl } : a.url ? { previewUrl: a.url } : {}),
      ...(a.status === 'uploaded'
        ? {
            ref: {
              id: a.key,
              name: a.name,
              mimeType: a.mimeType ?? (a.kind === 'image' ? 'image/*' : 'application/octet-stream'),
              kind: a.kind,
            },
          }
        : refPromise
          ? { refPromise }
          : {}),
    };
  }

  function waitForOwnUpload(a: DraftAttachment): Promise<AttachmentRef> {
    const p = waitForAttachmentUpload(attachmentDraftKey, a.key).then((settled) => {
      if (settled?.status === 'uploaded') {
        return {
          id: settled.key,
          name: settled.name,
          mimeType:
            settled.mimeType ?? (settled.kind === 'image' ? 'image/*' : 'application/octet-stream'),
          kind: settled.kind,
        };
      }
      throw new Error(`attachment upload failed: ${a.name}`);
    });
    silenceUnlessAwaited(p);
    return p;
  }

  function submitText(
    text: string,
    afterTurn = false,
    interrupt = false,
    dictated = false,
  ): boolean {
    if (resolving) return false;
    if (edit) {
      const edited = text.trim();
      if (!edited && !edit.allowEmpty) return false;
      edit.onSave(edited);
      return true;
    }
    if (sendBlocked) return false;
    if (sendInFlightRef.current) return false;
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return false;
    sendInFlightRef.current = true;

    const pending = attachments;
    if (pending.length > 0 && resolveChatId) {
      setValue(text);
      setResolving(true);
      void (async () => {
        let target: string | null;
        try {
          target = await resolveChatId();
        } finally {
          setResolving(false);
        }
        if (!target) {
          sendInFlightRef.current = false;
          return;
        }
        const realChatId = target;
        let promotedById = new Map<string, AttachmentRef>();
        try {
          const { refs } = await api.promoteNewChatDraftAttachments(attachmentDraftKey, realChatId);
          promotedById = new Map(refs.map((r) => [r.id, r]));
        } catch (err) {
          pushError(errorCopy.failed('upload'), { detail: (err as Error).message });
        }
        const files = pending.map((a) => {
          const promoted = promotedById.get(a.key);
          if (promoted) return { ...toOutgoingFile(a), ref: promoted };
          if (a.status === 'uploading') {
            const refPromise = waitForAttachmentUpload(attachmentDraftKey, a.key).then(
              async (settled) => {
                if (settled?.status !== 'uploaded') {
                  throw new Error(`attachment upload failed: ${a.name}`);
                }
                const { refs } = await api.promoteNewChatDraftAttachments(
                  attachmentDraftKey,
                  realChatId,
                );
                const match = refs.find((r) => r.id === settled.key);
                if (!match) throw new Error(`attachment upload failed: ${a.name}`);
                return match;
              },
            );
            silenceUnlessAwaited(refPromise);
            return toOutgoingFile(a, refPromise);
          }
          return toOutgoingFile(a);
        });
        setValue('');
        finishSend(trimmed, files, pending, realChatId, afterTurn, interrupt, dictated);
      })();
      return true;
    }

    setValue('');
    finishSend(
      trimmed,
      pending.map((a) =>
        toOutgoingFile(a, a.status === 'uploading' ? waitForOwnUpload(a) : undefined),
      ),
      pending,
      pending.length > 0 ? chatId : undefined,
      afterTurn,
      interrupt,
      dictated,
    );
    return true;
  }

  const submitRef = useRef(submitText);
  submitRef.current = submitText;
  const sendInFlightRef = useRef(false);

  function finishSend(
    trimmed: string,
    files: OutgoingFile[],
    pending: DraftAttachment[],
    resolvedChatId: string | undefined,
    afterTurn: boolean,
    interrupt = false,
    dictated = false,
  ): void {
    const hasFiles = files.length > 0;
    const args: Parameters<ComposerProps['onSend']> = dictated
      ? [trimmed, hasFiles ? files : undefined, resolvedChatId, { dictated: true }]
      : interrupt
        ? [trimmed, hasFiles ? files : undefined, resolvedChatId, { interrupt: true }]
        : afterTurn
          ? [trimmed, hasFiles ? files : undefined, resolvedChatId, { afterTurn: true }]
          : hasFiles
            ? [trimmed, files, resolvedChatId]
            : [trimmed];
    if (!running && onStop) setPendingSend(true);
    const sentKeys = pending.map((a) => a.key);
    const unhide = (): void => {
      if (sentKeys.length === 0) return;
      setSendingKeys((cur) => new Set([...cur].filter((k) => !sentKeys.includes(k))));
    };
    if (sentKeys.length > 0) setSendingKeys((cur) => new Set([...cur, ...sentKeys]));
    const onAccepted = (): void => {
      if (pending.length === 0) return;
      releaseSent(pending);
      unhide();
    };
    const restore = (): void => {
      unhide();
      setPendingSend(false);
      setValue((cur) => (cur.length === 0 ? trimmed : cur));
    };
    let result: ReturnType<ComposerProps['onSend']>;
    try {
      result = onSend(...args);
    } catch (err) {
      sendInFlightRef.current = false;
      unhide();
      throw err;
    }
    if (result instanceof Promise) {
      void result
        .then((ok) => {
          if (ok === false) restore();
          else onAccepted();
        })
        .catch((err) => {
          unhide();
          throw err;
        })
        .finally(() => {
          sendInFlightRef.current = false;
        });
    } else {
      sendInFlightRef.current = false;
      if (result === false) restore();
      else onAccepted();
    }
  }

  return (
    <form
      ref={formRef}
      className={`composer${dragDepth > 0 ? ' composer-drag-active' : ''}${edit ? ' composer-editing' : ''}${editingTurn ? ' composer-editing-turn' : ''}`}
      data-testid={edit ? 'msg-editor' : 'composer'}
      data-chat-id={chatId}
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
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
      {claudeDisconnected && !edit && !isNewChat ? (
        <div className="composer-signed-out" data-testid="composer-signed-out" role="status">
          <span>Sign in to {providerNameForModel(accountModel)} to send messages.</span>
          <Link to={CONNECT_PATH}>Sign in</Link>
        </div>
      ) : null}
      {dragDepth > 0 ? (
        <div className="composer-drop-hint" data-testid="composer-drop-hint" aria-hidden>
          {dropDisabled ? 'Can’t attach right now' : 'Drop to attach'}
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
      {visibleAttachments.length > 0 ? (
        <div className="composer-attachments" data-testid="composer-attachments">
          {visibleAttachments.map((a) => (
            <div
              key={a.key}
              className={`composer-attachment${resolving || a.status === 'uploading' ? ' uploading' : ''}${a.status === 'failed' ? ' failed' : ''}`}
              data-testid="composer-attachment"
            >
              {a.kind === 'image' && (a.previewUrl ?? a.url) ? (
                <button
                  type="button"
                  className="att-preview"
                  data-testid="composer-attachment-preview"
                  aria-label={`preview ${a.name}`}
                  title="Preview image"
                  onClick={() => setPreviewing(a)}
                >
                  <img src={a.previewUrl ?? a.url} alt={a.name} />
                </button>
              ) : (
                <FileText size={18} aria-hidden />
              )}
              <span className="att-name">{a.name}</span>
              {a.status === 'failed' ? (
                <>
                  <span className="att-status" data-testid="composer-attachment-not-uploaded">
                    Not uploaded
                  </span>
                  <button
                    type="button"
                    className="att-retry"
                    data-testid="composer-attachment-retry"
                    aria-label={`retry ${a.name}`}
                    title="Retry"
                    onClick={() =>
                      retryAttachmentAction(attachmentDraftKey, attachmentTarget, a.key)
                    }
                  >
                    Retry
                  </button>
                </>
              ) : null}
              {a.kind === 'image' && a.file ? (
                <button
                  type="button"
                  className="att-markup"
                  data-testid="composer-attachment-markup"
                  aria-label={`markup ${a.name}`}
                  title="Markup image"
                  onClick={() => setAnnotating(a)}
                  disabled={resolving}
                >
                  <Pencil size={14} aria-hidden />
                </button>
              ) : null}
              <button
                type="button"
                className="att-remove"
                data-testid="composer-attachment-remove"
                aria-label={`remove ${a.name}`}
                title="Remove attachment"
                onClick={() => removeAttachment(a.key)}
                disabled={resolving}
              >
                <CloseIcon size={16} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {previewing && (previewing.previewUrl ?? previewing.url) ? (
        <ImageLightbox
          url={(previewing.previewUrl ?? previewing.url)!}
          alt={previewing.name}
          downloadName={previewing.name}
          onClose={() => setPreviewing(null)}
        />
      ) : null}
      {annotating?.file ? (
        <ImageAnnotator
          file={annotating.file}
          onCancel={() => setAnnotating(null)}
          onDone={(file) => {
            replaceAttachmentFile(annotating.key, file);
            setAnnotating(null);
          }}
        />
      ) : null}
      {sketching ? (
        <ImageAnnotator
          onCancel={() => setSketching(false)}
          onDone={(file) => {
            addFiles([file]);
            setSketching(false);
          }}
        />
      ) : null}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        data-testid="composer-file-input"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {micState === 'recording' || dictModeOn ? <LevelBar level={micLevel} /> : null}
      {dictModeOn ? (
        <div
          className="dictation-status"
          data-testid="dictation-mode-status"
          data-state={dictPending > 0 ? 'transcribing' : 'recording'}
          role="status"
        >
          {dictPending > 0 ? 'Dictating… sending' : 'Dictating…'}
        </div>
      ) : null}
      <div className="composer-row">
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
                    const next = thread.filter(
                      (_, j) => j !== i && !(j === i + 1 && thread[j]?.kind === 'reply'),
                    );
                    setValue(joinThread(next, body));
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
                  setValue(
                    joinThread(
                      thread.map((t, j) => (j === i ? { kind: 'reply', text: e.target.value } : t)),
                      body,
                    ),
                  )
                }
              />
            ),
          )}
          {micState === 'recording' ? (
            <div
              className="composer-dict-grip"
              data-testid="composer-dict-grip"
              role="separator"
              aria-label="Resize dictation box"
              onPointerDown={dragGrip}
            />
          ) : null}
          <div className={`composer-input-wrap${edit ? '' : ' has-add'}`}>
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
              data-testid={edit ? 'msg-edit-input' : 'composer-input'}
              placeholder={
                suppressPlaceholder ? undefined : offline ? 'Reconnecting…' : placeholderText
              }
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
                  setValue(joinThread(thread, edit.text));
                  setCursorPos(edit.caret);
                  skills.reopen();
                  jobs.reopen();
                  return;
                }
                setValue(joinThread(thread, e.target.value));
                skills.reopen();
                jobs.reopen();
                syncCursor(e.target);
              }}
              onClick={(e) => syncCursor(e.currentTarget)}
              onKeyUp={(e) => syncCursor(e.currentTarget)}
              onSelect={(e) => syncCursor(e.currentTarget)}
              onPaste={onPaste}
              onScroll={(e) => syncMirrors(e.currentTarget)}
              onFocus={() => {
                if (!edit) useComposerDraftStore.getState().setFocused(chatId, true);
              }}
              onBlur={() => {
                if (edit) return;
                const applied = useComposerDraftStore.getState().setFocused(chatId, false);
                if (applied !== undefined) setValue(applied);
              }}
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
                      setValue(
                        joinThread(
                          thread,
                          body.slice(0, chip.start) + body.slice(el.selectionStart),
                        ),
                      );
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
                if (e.key === 'Escape' && dictModeRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  stopDictationMode(true);
                  return;
                }
                if (e.key === 'Escape' && micState !== 'idle') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelRecording();
                  return;
                }
                if (e.key === 'Escape' && editingTurn) {
                  e.preventDefault();
                  e.stopPropagation();
                  editingTurn.onCancel();
                  return;
                }
                if (e.key === 'Escape' && edit) {
                  e.preventDefault();
                  e.stopPropagation();
                  edit.onCancel();
                  return;
                }
                if (e.key === 'Escape' && running && onStop) {
                  e.preventDefault();
                  e.stopPropagation();
                  onStop();
                  return;
                }
                // Chat convention: Enter sends, Shift+Enter inserts a newline. IME
                // composition (e.g. for CJK input) must not be hijacked — Enter there
                // commits the candidate.
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                if (e.shiftKey && !(e.metaKey || e.ctrlKey)) return; // newline
                if (edit && !isSubmitChord(e)) return;
                e.preventDefault();
                handleSubmit(e.shiftKey);
              }}
              disabled={claudeDisconnected && !isNewChat}
              rows={1}
            />
            <button
              type="button"
              className={`voice-note-btn ${noteActive || micState !== 'idle' || dictModeOn ? 'active' : ''}${micState === 'transcribing' ? ' busy' : ''}`}
              data-testid="voice-note-btn"
              aria-label="dictate into message"
              aria-pressed={noteActive || micState !== 'idle' || dictModeOn}
              title={
                !offline && !hostOnline
                  ? 'Voice unavailable while the host is offline (audio can’t be queued)'
                  : dictationNeedsSetup
                    ? 'Set up dictation'
                    : micState === 'transcribing'
                      ? 'Transcribing…'
                      : shortcutTitle('Dictate', chordGlyphs(dictateChord))
              }
              // Only the primary button dictates: a right-click opens the mic
              // menu (onContextMenu), and its own mousedown must not also start
              // a hold-to-talk recording.
              onMouseDown={(e) => {
                if (e.button === 0) onMicDown(e.timeStamp);
              }}
              onMouseUp={(e) => {
                if (e.button === 0) onMicUp(e.timeStamp);
              }}
              onContextMenu={(e) => {
                if (
                  voiceDisabled ||
                  dictationNeedsSetup ||
                  noteActive ||
                  micState !== 'idle' ||
                  dictModeOn
                ) {
                  e.preventDefault();
                  return;
                }
                micMenu.openAt(e);
              }}
              onMouseLeave={(e) => {
                if (pressAt.current !== null) onMicUp(e.timeStamp);
              }}
              disabled={voiceDisabled || micState === 'transcribing'}
            >
              <Mic size={ICON_SIZE} aria-hidden />
            </button>
            {micState === 'recording' ? (
              <button
                type="button"
                className="composer-dict-cancel"
                data-testid="composer-dict-cancel"
                aria-label="Cancel dictation"
                title="Cancel dictation"
                onClick={cancelRecording}
              >
                <CloseIcon size={ICON_SIZE} />
              </button>
            ) : null}
            {edit ? null : (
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
                disabled={linkOrCredentialBlocked || resolving}
              >
                <Plus size={ICON_SIZE} aria-hidden />
              </button>
            )}
          </div>
        </div>
        <div
          ref={actionsRef}
          className={compactActions ? 'composer-actions is-compact' : 'composer-actions'}
        >
          {edit ? null : (
            <CallControls
              chatId={chatId}
              iconSize={ICON_SIZE}
              voiceDisabled={voiceDisabled}
              resolveChatId={resolveChatId}
              onStartCall={onStartCall}
              onStartMeeting={onStartMeeting}
              onOpenVoiceSettings={onOpenVoiceSettings}
            />
          )}
          {edit ? null : (
            <div className="composer-settings">
              {chatId === 'new' ? null : <PermissionControl chatId={chatId} iconSize={ICON_SIZE} />}
              {micState === 'idle' ? <ChatModelControl chatId={chatId} /> : null}
              <EffortControl chatId={chatId} />
            </div>
          )}
          <div className="composer-actions-end">
            {edit ? null : <ContextRing chatId={chatId} />}
            {edit ? (
              <>
                <button
                  type="button"
                  className="msg-edit-cancel"
                  data-testid="msg-edit-cancel"
                  onClick={edit.onCancel}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="msg-edit-save"
                  data-testid="msg-edit-save"
                  disabled={!edit.allowEmpty && !hasContent}
                >
                  Save
                  <span className="btn-chord" data-testid="msg-edit-save-chord" aria-hidden="true">
                    {shortcutLabel('⌘↵')}
                  </span>
                </button>
              </>
            ) : showStop ? (
              <button
                type="button"
                className="stop-btn"
                data-testid="stop-btn"
                aria-label="stop turn"
                title={shortcutTitle('Stop', 'Esc')}
                onClick={onStop}
                disabled={offline}
              >
                <Square size={ICON_SIZE} aria-hidden />
              </button>
            ) : checking ? (
              <button
                type="button"
                className="send-btn composer-checking-btn"
                data-testid="composer-checking"
                aria-label={
                  checkingHookNames && checkingHookNames.length > 0
                    ? `checking: ${checkingHookNames.join(', ')}`
                    : 'checking'
                }
                title={
                  checkingHookNames && checkingHookNames.length > 0
                    ? `Checking… (${checkingHookNames.join(', ')})`
                    : 'Checking…'
                }
                disabled
              >
                Checking…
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
                disabled={sendBlocked || resolving || !hasContent}
                onContextMenu={sendMenu.openAt}
              >
                <Send size={ICON_SIZE} aria-hidden />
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
      <ContextMenu
        anchor={micMenu.anchor}
        items={micMenuItems}
        onClose={micMenu.close}
        label="Dictation"
        testId="mic-menu"
      />
      <ContextMenu
        anchor={sendMenu.anchor}
        items={sendMenuItems}
        onClose={sendMenu.close}
        label="Send options"
        testId="send-menu"
      />
      {scheduling ? (
        <div className="composer-schedule" data-testid="schedule-send">
          <DateTimeField
            label="Send at"
            value={scheduling.at}
            onChange={(at) => setScheduling({ at, error: null })}
            testId="schedule-at"
          />
          <button
            type="button"
            data-testid="schedule-confirm"
            onClick={() => void confirmSchedule()}
          >
            Schedule
          </button>
          <button type="button" data-testid="schedule-cancel" onClick={() => setScheduling(null)}>
            Cancel
          </button>
          {scheduling.error ? (
            <span role="alert" data-testid="schedule-error">
              {scheduling.error}
            </span>
          ) : null}
        </div>
      ) : null}
    </form>
  );
});
