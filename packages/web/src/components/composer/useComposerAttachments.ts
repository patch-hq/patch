import { useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent } from 'react';
import { errorCopy } from '@patch/wire';
import { dragHasFiles, filesFromDataTransfer } from '../../lib/dropFiles.js';
import { attachmentScope, useAttachBlocked } from '../../lib/attachmentScope.js';
import { releaseSent } from '../../lib/outgoingAttachments.js';
import { LONG_PASTE_CHARS } from '../../lib/pastedText.js';
import {
  landedKey,
  NO_ATTACHMENTS,
  useComposerAttachmentStore,
  type DraftAttachment,
} from '../../stores/composerAttachmentStore.js';
import { useAttachmentSending } from '../../stores/attachmentSending.js';
import { useUiStore } from '../../stores/uiStore.js';
import { pastedTextName } from '@patch/client';

interface Options {
  chatId: string;
  newChatDraftId: string | undefined;
  /** The composer makes the chat on first send (a new chat). */
  isNewChat: boolean;
  selectedModel: string | undefined;
  /** A message editor takes no attachments. */
  isEdit: boolean;
}

export type ComposerAttachments = ReturnType<typeof useComposerAttachments>;

/** The files attached to one composer: the store's list, adding by picker, paste and drop, and the markup/sketch/preview overlays. */
export function useComposerAttachments({
  chatId,
  newChatDraftId,
  isNewChat,
  selectedModel,
  isEdit,
}: Options) {
  const scope = attachmentScope(chatId, newChatDraftId, isNewChat);
  const store = useComposerAttachmentStore;
  const all = store((s) => s.byKey[scope.key] ?? NO_ATTACHMENTS);
  const sending = useAttachmentSending((s) => s.sending[scope.key]);
  const resolving = useAttachmentSending((s) => s.resolving[scope.key] === true);
  const hidden = new Set((sending ?? []).flatMap((k) => [k, landedKey(scope.key, k)]));
  const visible = all.filter((a) => !hidden.has(a.key));
  const blocked = useAttachBlocked(scope.key, chatId, selectedModel);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragDepth, setDragDepth] = useState(0);
  const [annotating, setAnnotating] = useState<DraftAttachment | null>(null);
  const [sketching, setSketching] = useState(false);
  const [previewing, setPreviewing] = useState<DraftAttachment | null>(null);

  function addFiles(files: FileList | File[]): void {
    const list = Array.from(files);
    if (list.length === 0) return;
    if (isEdit) {
      useUiStore
        .getState()
        .pushError(errorCopy.title('cantAttach'), { detail: 'Editing a message' });
      return;
    }
    store.getState().attach(scope.key, scope.target, list);
  }

  const swallow = (e: DragEvent): void => {
    e.preventDefault();
    e.stopPropagation();
  };
  const drop = {
    onDragEnter(e: DragEvent): void {
      if (!dragHasFiles(e)) return;
      swallow(e);
      setDragDepth((d) => d + 1);
    },
    onDragOver(e: DragEvent): void {
      if (!dragHasFiles(e)) return;
      swallow(e);
      e.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    },
    onDragLeave(e: DragEvent): void {
      if (!dragHasFiles(e)) return;
      swallow(e);
      setDragDepth((d) => Math.max(0, d - 1));
    },
    onDrop(e: DragEvent): void {
      if (!dragHasFiles(e)) return;
      swallow(e);
      setDragDepth(0);
      void filesFromDataTransfer(e.dataTransfer).then((files) => {
        if (!blocked) addFiles(files);
      });
    },
  };

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>): void {
    const items = e.clipboardData?.items;
    if (!items) return;
    const text = e.clipboardData.getData?.('text/plain') ?? '';
    if (!isEdit && text.length >= LONG_PASTE_CHARS) {
      e.preventDefault();
      addFiles([new File([text], pastedTextName(text), { type: 'text/markdown' })]);
      return;
    }
    const imgs = Array.from(items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .flatMap((item) => item.getAsFile() ?? []);
    if (imgs.length > 0) {
      e.preventDefault();
      addFiles(imgs);
    }
  }

  return {
    scope,
    all,
    visible,
    blocked,
    resolving,
    addFiles,
    onPaste,
    drop,
    dragActive: dragDepth > 0,
    fileInputRef,
    pickFile: () => fileInputRef.current?.click(),
    startSketch: () => setSketching(true),
    annotating,
    setAnnotating,
    sketching,
    setSketching,
    previewing,
    setPreviewing,
    remove: (key: string) => store.getState().remove(scope.key, scope.target, key),
    retry: (key: string) => store.getState().retry(scope.key, scope.target, key),
    replaceFile: (key: string, file: File) =>
      store.getState().replaceFile(scope.key, scope.target, key, file),
    /** Hide the chips a send has taken while it is in flight. */
    hide: (keys: string[], on: boolean) =>
      useAttachmentSending.getState().setSending(scope.key, keys, on),
    setResolving: (on: boolean) => useAttachmentSending.getState().setResolving(scope.key, on),
    release: (pending: DraftAttachment[]) => releaseSent(scope.key, chatId, isNewChat, pending),
  };
}
