// A page that opens with a recording still on the device takes it up: read it, land its words where the
// dictation was, remove the audio. The words are put in place first and only then marked landed, so a crash
// before the mark reads the recording again and puts the words in twice (which the person can see and delete),
// never none; a crash after it only removes the audio (spec/07 § Nothing said is lost).

import type { RecordingMeta } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { readingOf } from '@patch/wire/recording-pieces';
import {
  followRetargets,
  useDictationSessionStore,
  type DictationTarget,
} from '../stores/dictationSessionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { landWords } from './composerDraftText.js';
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
  const nothingHeard = (): void =>
    useUiStore
      .getState()
      .pushError(errorCopy.title('nothingHeard'), { detail: 'Recording removed' });
  const pcm = meta.landed ? new Int16Array(0) : await recordings.store.read(meta.id);
  if (meta.landed) {
    // Its words landed before the page went; only the audio is left.
    await confirm(meta.id, release);
    return;
  }
  if (pcm.length === 0) {
    nothingHeard();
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
    // The words are put where they go first, and only then marked landed and the audio let go.
    if (words) {
      const target = sessions().session?.target ?? meta.target;
      if (landWords(target, words).newDraft)
        useUiStore.getState().pushError(errorCopy.title('wordsInNewDraft'), {
          detail: 'the input is gone: the words are in a new chat draft',
        });
      await recordings.store.patch(meta.id, { landed: true });
    } else nothingHeard();
    unfollow();
    sessions().end(token);
    await confirm(meta.id, release);
  };
  await read();
}
