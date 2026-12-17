// Live-transcript session for dictation mode on the phone (spec/07 § Dictation
// mode). Unlike `startDictation`, it owns no microphone: the caller pushes the
// PCM it is already capturing, and gets the host's interim transcript back.
// A failure is reported through `onPreviewError`, never swallowed, and never
// affects the capture it decorates.

import { openNoteSocket } from './dictationSocket';

export interface DictationPreview {
  push(pcm: Int16Array): void;
  stop(): void;
}

export function startDictationPreview(
  chatId: string,
  onPartial: (text: string) => void,
  onPreviewError: (message: string) => void,
): DictationPreview {
  const socket = openNoteSocket(chatId, 'preview', {
    onFrame: (frame) => {
      if (frame.type === 'audio.transcript_partial') onPartial(frame.text);
    },
    onFail: (f) => onPreviewError(f.message),
  });
  return { push: (pcm) => socket.send(pcm), stop: () => socket.close() };
}
