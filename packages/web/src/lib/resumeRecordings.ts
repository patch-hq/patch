// A page that opens with a recording still on the device takes it up: read it, land its words where the
// dictation was, remove the audio. Words are marked landed first, so a crash between landing and removal
// only removes the audio on the next open (spec/07 § Nothing said is lost).

import type { RecordingMeta } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { readingOf } from '@patch/wire/recording-pieces';
import {
  followRetargets,
  useDictationSessionStore,
  type DictationTarget,
} from '../stores/dictationSessionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { appendToDraft, keepInNewDraft } from './composerDraftText.js';
import { landLateWords } from './composerMic.js';
import { holdRecording } from './recordingLock.js';
import { recordings } from './recordings.js';
import { transcribeReading } from './transcribeReading.js';

const sessions = () => useDictationSessionStore.getState();

async function confirm(id: string, release: () => void): Promise<void> {
  try {
    await recordings.store.remove(id);
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    return;
  } finally {
    release();
  }
  await resumeRecordings();
}

/** Take up the oldest recording of this account that no other page is making or reading. */
export async function resumeRecordings(): Promise<void> {
  if (sessions().session) return;
  for (const meta of await recordings.store.list(recordings.accountId())) {
    const release = await holdRecording(meta.id);
    if (release) {
      await takeUp(meta, release);
      return;
    }
  }
}

async function takeUp(meta: RecordingMeta<DictationTarget>, release: () => void): Promise<void> {
  const pcm = meta.landed ? new Int16Array(0) : await recordings.store.read(meta.id);
  if (meta.landed || pcm.length === 0) {
    await confirm(meta.id, release);
    return;
  }
  const reading = readingOf(pcm);
  const discard = (): void => {
    unfollow();
    sessions().end(token);
    void confirm(meta.id, release);
  };
  const token = sessions().begin(meta.target, { stop: () => undefined, cancel: discard });
  // A chat made from the new-chat draft this was going into: the recording follows it, and so do the words.
  const unfollow = followRetargets(token, (target) => {
    void recordings.store.patch(meta.id, { target });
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
        cancel: discard,
        retry: () => void read(),
      });
      return;
    }
    await recordings.store.patch(meta.id, { landed: true });
    if (words) {
      const target = sessions().session?.target ?? meta.target;
      const key = { chatId: target.id, newChatDraftId: target.draftId };
      landLateWords(target.draftId ?? target.id, words, () => {
        if (!appendToDraft(key, words)) {
          keepInNewDraft(words);
          useUiStore.getState().pushError(errorCopy.title('wordsInNewDraft'), {
            detail: 'the new-chat draft is gone: the words are in a new chat draft',
          });
        }
      });
    }
    unfollow();
    sessions().end(token);
    await confirm(meta.id, release);
  };
  await read();
}
