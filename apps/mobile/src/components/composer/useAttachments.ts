import React from 'react';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { errorCopy, type AttachmentRef } from '@patch/wire';
import type { AnnotatedImage } from '../ImageAnnotatorModal';
import { pastedTextName } from '../../lib/longPaste';
import { ensurePermission } from '../../lib/permissionGate';
import type { OutboxFile } from '@patch/outbox';
import {
  NO_ATTACHMENTS,
  useComposerAttachmentStore,
  waitForAttachmentUpload,
  type AttachmentTarget,
  type PendingAttachment,
} from '../../stores/composerAttachmentStore';
import { useUiStore } from '../../stores/uiStore';

type NewFile = { uri: string; name: string; mimeType: string; width?: number; height?: number };

function pushFailure(kind: Parameters<typeof errorCopy.failed>[0], e: unknown): void {
  useUiStore.getState().pushError(errorCopy.failed(kind), { detail: (e as Error).message });
}

/** One attachment as the outbox carries it; on a new chat's draft the files move to the chat first, so no ref is claimed. */
export function toOutboxFile(a: PendingAttachment, isNewChatDraft: boolean): OutboxFile {
  return {
    key: a.key,
    name: a.name,
    mimeType: a.mimeType,
    kind: a.kind,
    ...(a.uri ? { source: a.uri } : {}),
    ...(a.url ? { url: a.url } : {}),
    ...(a.width !== undefined ? { width: a.width } : {}),
    ...(a.height !== undefined ? { height: a.height } : {}),
    ...(a.status === 'uploaded' && !isNewChatDraft
      ? { ref: { id: a.key, name: a.name, mimeType: a.mimeType, kind: a.kind } }
      : {}),
  };
}

/**
 * What goes into the message besides text: pick, photograph, paste, annotate
 * and sketch. Held per draft key in a store, so the share sheet can drop a file
 * into the composer; an edit composer has none.
 */
export function useAttachments({
  chatId,
  isNewChatDraft,
  edit,
}: {
  chatId: string;
  isNewChatDraft: boolean;
  edit: boolean;
}) {
  const target: AttachmentTarget = isNewChatDraft
    ? { kind: 'new-chat-draft', draftId: chatId }
    : { kind: 'chat', chatId };
  const stored = useComposerAttachmentStore((s) => s.byKey[chatId] ?? NO_ATTACHMENTS);
  const all = edit ? NO_ATTACHMENTS : stored;

  const add = (files: NewFile[]): void =>
    useComposerAttachmentStore.getState().attach(chatId, target, files);
  const remove = (key: string): void =>
    useComposerAttachmentStore.getState().remove(chatId, target, key);
  const retry = (key: string): void =>
    useComposerAttachmentStore.getState().retry(chatId, target, key);

  const [annotating, setAnnotating] = React.useState<PendingAttachment | null>(null);
  const [sketching, setSketching] = React.useState(false);
  const [viewing, setViewing] = React.useState<{ url: string; name: string } | null>(null);

  async function pick(
    kind: 'attach' | 'photo',
    launch: () => Promise<ImagePicker.ImagePickerResult>,
    fallbackName: string,
    permission: 'photos' | 'camera',
  ): Promise<void> {
    try {
      if (!(await ensurePermission(permission)))
        throw new Error(
          `${permission === 'photos' ? 'photo library' : 'camera'} permission denied`,
        );
      const res = await launch();
      if (res.canceled) return;
      add(
        res.assets.map((asset) => ({
          uri: asset.uri,
          name: asset.fileName ?? `${fallbackName}-${Date.now()}.jpg`,
          mimeType: asset.mimeType ?? 'image/jpeg',
          width: asset.width,
          height: asset.height,
        })),
      );
    } catch (e) {
      pushFailure(kind, e);
    }
  }

  return {
    all,
    add,
    remove,
    retry,
    annotating,
    setAnnotating,
    sketching,
    setSketching,
    viewing,
    setViewing,
    finishAnnotation(next: AnnotatedImage): void {
      const original = annotating;
      setAnnotating(null);
      if (original === null) return;
      try {
        useComposerAttachmentStore.getState().replace(chatId, target, original.key, next);
      } catch (e) {
        pushFailure('annotate', e);
      }
    },
    finishSketch(next: AnnotatedImage): void {
      setSketching(false);
      add([next]);
    },
    pickImage: () =>
      pick(
        'attach',
        () =>
          ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            quality: 1,
            allowsMultipleSelection: true,
          }),
        'image',
        'photos',
      ),
    takePhoto: () =>
      pick(
        'photo',
        () => ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 }),
        'photo',
        'camera',
      ),
    async pickDocument(): Promise<void> {
      try {
        const res = await DocumentPicker.getDocumentAsync({
          type: '*/*',
          multiple: true,
          // A readable local file even when the pick came from a cloud provider.
          copyToCacheDirectory: true,
        });
        if (res.canceled) return;
        add(
          res.assets.map((asset) => ({
            uri: asset.uri,
            name: asset.name,
            mimeType: asset.mimeType ?? 'application/octet-stream',
          })),
        );
      } catch (e) {
        pushFailure('attach', e);
      }
    },
    /** A long text paste becomes a markdown file attached like a picked one. */
    async attachPastedText(inserted: string): Promise<void> {
      try {
        const uri = `${FileSystem.cacheDirectory}pasted-text-${Date.now()}.md`;
        await FileSystem.writeAsStringAsync(uri, inserted, {
          encoding: FileSystem.EncodingType.UTF8,
        });
        add([{ uri, name: pastedTextName(inserted), mimeType: 'text/markdown' }]);
      } catch (e) {
        pushFailure('attach', e);
      }
    },
    /** Wait for an attach-time upload on this chat's draft to settle. */
    waitForOwnUpload(a: PendingAttachment): Promise<AttachmentRef> {
      const p = waitForAttachmentUpload(chatId, a.key).then((settled) => {
        if (settled?.status === 'uploaded') {
          return {
            id: settled.key,
            name: settled.name,
            mimeType: settled.mimeType,
            kind: settled.kind,
          };
        }
        throw new Error(`attachment upload failed: ${a.name}`);
      });
      p.catch(() => {});
      return p;
    },
    /** The files of a sent message now belong to it, not the draft. Returns what was released. */
    detach(keys: string[]): PendingAttachment[] {
      return useComposerAttachmentStore.getState().detach(chatId, keys);
    },
  };
}

export type Attachments = ReturnType<typeof useAttachments>;
