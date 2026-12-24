// A page that opens with a recording still on the device takes it up: read it, land its words where the
// dictation was, remove the audio. Words are marked landed first, so a crash between landing and removal
// only removes the audio on the next open (spec/07 § Nothing said is lost).

import { errorCopy } from '@patch/wire';
import { readingOf } from '@patch/wire/recording-pieces';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { appendToDraft } from './composerDraftText.js';
import { landLateWords } from './composerMic.js';
import { recordings } from './recordings.js';
import { transcribeReading } from './transcribeReading.js';

const sessions = () => useDictationSessionStore.getState();

async function confirm(id: string): Promise<void> {
  try {
    await recordings.store.remove(id);
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    return;
  }
  await resumeRecordings();
}

export async function resumeRecordings(): Promise<void> {
  if (sessions().session) return;
  const [meta] = await recordings.store.list(recordings.accountId());
  if (!meta) return;
  const pcm = meta.landed ? new Int16Array(0) : await recordings.store.read(meta.id);
  if (meta.landed || pcm.length === 0) {
    await confirm(meta.id);
    return;
  }
  const reading = readingOf(pcm);
  const { target } = meta;
  const token = sessions().begin(target, {
    stop: () => undefined,
    cancel: () => {
      sessions().end(token);
      void confirm(meta.id);
    },
  });
  const read = async (): Promise<void> => {
    sessions().setPhase(token, 'transcribing');
    let words: string;
    try {
      words = await transcribeReading(reading);
    } catch (e) {
      sessions().setPhase(token, 'error', `Not read: ${(e as Error).message}`);
      sessions().setControls(token, {
        stop: () => undefined,
        cancel: () => {
          sessions().end(token);
          void confirm(meta.id);
        },
        retry: () => void read(),
      });
      return;
    }
    await recordings.store.patch(meta.id, { landed: true });
    if (words) {
      const key = { chatId: target.id, newChatDraftId: target.draftId };
      landLateWords(target.draftId ?? target.id, words, () => {
        if (!appendToDraft(key, words))
          useUiStore.getState().pushError(errorCopy.title('wordsNotKept'), {
            detail: `the new-chat draft is gone: "${words}"`,
          });
      });
    }
    sessions().end(token);
    await confirm(meta.id);
  };
  await read();
}
