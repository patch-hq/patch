// What goes into a message besides its text (spec/15 § Composer → Attachments):
// the camera, the photo library, any file, a pasted image or long paste, a
// sketch, an annotated image. Each is attached to the draft, which uploads it
// straight away; Send hands the turn to the outbox.

import React from 'react';
import type { TextInputInstance } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { errorCopy } from '@patch/wire';
import type { AnnotatedImage } from '../ImageAnnotatorModal';
import { receiveImagePaste } from '../../lib/nativePaste';
import { pastedTextName } from '../../lib/longPaste';
import { ensurePermission } from '../../lib/permissionGate';
import {
  NO_ATTACHMENTS,
  useComposerAttachmentStore,
  type AttachmentTarget,
  type PendingAttachment,
} from '../../stores/composerAttachmentStore';
import { useUiStore } from '../../stores/uiStore';

export function useComposerAttachments(
  chatId: string,
  isNewChatDraft: boolean,
  editing: boolean,
  inputRef: React.RefObject<TextInputInstance | null>,
) {
  const attachmentTarget: AttachmentTarget = isNewChatDraft
    ? { kind: 'new-chat-draft', draftId: chatId }
    : { kind: 'chat', chatId };
  const storedAttachments = useComposerAttachmentStore((s) => s.byKey[chatId] ?? NO_ATTACHMENTS);
  const attachments = editing ? NO_ATTACHMENTS : storedAttachments;
  const addAttachments = (
    files: Array<{ uri: string; name: string; mimeType: string; width?: number; height?: number }>,
  ): void => {
    useComposerAttachmentStore.getState().attach(chatId, attachmentTarget, files);
  };
  const removeAttachment = (key: string): void => {
    useComposerAttachmentStore.getState().remove(chatId, attachmentTarget, key);
  };
  // The image being marked up (spec/15 § Composer — attachments). Done swaps
  // the annotated PNG in for it, in the same place in the chip row.
  const [annotating, setAnnotating] = React.useState<PendingAttachment | null>(null);
  const [viewing, setViewing] = React.useState<{ url: string; name: string } | null>(null);
  const finishAnnotation = (next: AnnotatedImage): void => {
    const original = annotating;
    setAnnotating(null);
    if (original === null) return;
    try {
      useComposerAttachmentStore.getState().replace(chatId, attachmentTarget, original.key, next);
    } catch (e) {
      useUiStore
        .getState()
        .pushError(errorCopy.failed('annotate'), { detail: (e as Error).message });
    }
  };

  // Pen button → a blank page to draw on, no photo needed; Done attaches the
  // drawing as a new image chip.
  const [sketching, setSketching] = React.useState(false);
  const finishSketch = (next: AnnotatedImage): void => {
    setSketching(false);
    addAttachments([next]);
  };

  // Image button → photo library. NO FALLBACK: a denied permission surfaces an
  // error rather than silently doing nothing.
  const pickImage = async (): Promise<void> => {
    try {
      if (!(await ensurePermission('photos'))) throw new Error('photo library permission denied');
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
        // Multi-select (spec/15 § Composer): a phone pick is a whole trip
        // through the OS picker, so one trip must be able to bring back every
        // image the user wants — never one-per-tap.
        allowsMultipleSelection: true,
      });
      if (res.canceled) return;
      addAttachments(
        res.assets.map((asset) => ({
          uri: asset.uri,
          name: asset.fileName ?? `image-${Date.now()}.jpg`,
          mimeType: asset.mimeType ?? 'image/jpeg',
          width: asset.width,
          height: asset.height,
        })),
      );
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('attach'), { detail: (e as Error).message });
    }
  };

  // Camera button → take a photo NOW (spec/15 § Composer). One tap, not a
  // hidden long-press: on a phone the thing you want to send often doesn't
  // exist yet. The capture is an ordinary image attachment from here on — same
  // chip, same downscale, same upload. NO FALLBACK: a denied camera permission
  // surfaces an error rather than silently doing nothing.
  const takePhoto = async (): Promise<void> => {
    try {
      if (!(await ensurePermission('camera'))) throw new Error('camera permission denied');
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 1,
      });
      if (res.canceled) return;
      addAttachments(
        res.assets.map((asset) => ({
          uri: asset.uri,
          name: asset.fileName ?? `photo-${Date.now()}.jpg`,
          mimeType: asset.mimeType ?? 'image/jpeg',
          width: asset.width,
          height: asset.height,
        })),
      );
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('photo'), { detail: (e as Error).message });
    }
  };

  // A long text paste is saved to a cache file and attached like a picked file.
  // NO FALLBACK: a failed write surfaces an error and the pasted text is lost
  // from the input only because the write was refused — never silently.
  const attachPastedText = async (inserted: string): Promise<void> => {
    try {
      const uri = `${FileSystem.cacheDirectory}pasted-text-${Date.now()}.md`;
      await FileSystem.writeAsStringAsync(uri, inserted, {
        encoding: FileSystem.EncodingType.UTF8,
      });
      addAttachments([{ uri, name: pastedTextName(inserted), mimeType: 'text/markdown' }]);
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('attach'), { detail: (e as Error).message });
    }
  };

  // Paperclip button → OS file picker (any type).
  const pickDocument = async (): Promise<void> => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        // ANY type, stated explicitly (spec/15 § Composer — "Attaching is never
        // limited to photos"), and multi-select for the same reason as the
        // image picker. `copyToCacheDirectory` gives the upload a readable
        // local file even when the pick came from a cloud provider (Drive).
        type: '*/*',
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (res.canceled) return;
      addAttachments(
        res.assets.map((asset) => ({
          uri: asset.uri,
          name: asset.name,
          mimeType: asset.mimeType ?? 'application/octet-stream',
        })),
      );
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('attach'), { detail: (e as Error).message });
    }
  };

  // Image paste (spec/15 § Composer — "Paste"): long-press → Paste of an image,
  // or a keyboard's image insertion, lands here through the PatchPaste native
  // listener on the input and is attached like a picked image. Text paste
  // never reaches this — the input pastes it as plain text itself.
  //
  // Attached only once the input has laid out. On the New Architecture a
  // component's effects run before Fabric has mounted its native view, so
  // asking the native module for the EditText from the first effect found
  // nothing ("no mounted view for tag") and every screen with a composer
  // showed a Paste failed toast. A layout event means the view exists.
  const [inputLaidOut, setInputLaidOut] = React.useState(false);
  React.useEffect(
    () =>
      inputLaidOut
        ? receiveImagePaste(inputRef.current, {
            onImages: (files) => addAttachments(files),
            onError: (message) =>
              useUiStore.getState().pushError(errorCopy.failed('paste'), { detail: message }),
          })
        : undefined,
    // addAttachments closes over chatId/attachmentTarget only.
    [chatId, isNewChatDraft, inputLaidOut],
  );

  return {
    attachments,
    attachmentTarget,
    addAttachments,
    removeAttachment,
    annotating,
    setAnnotating,
    finishAnnotation,
    viewing,
    setViewing,
    sketching,
    setSketching,
    finishSketch,
    pickImage,
    takePhoto,
    pickDocument,
    attachPastedText,
    onInputLaidOut: () => setInputLaidOut(true),
  };
}
