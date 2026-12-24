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
import { sendLandedDraft } from './dictatedSend.js';
import { holdRecording } from './recordingLock.js';
import { recordings } from './recordings.js';
import { transcribeReading } from './transcribeReading.js';

const sessions = () => useDictationSessionStore.getState();

// Recordings this page could not take up or remove: said once, and left alone until the page is opened again, so
// one failing store never loops and words that landed here are never landed twice here.
const given = new Set<string>();

/** A failure on a recording: said once, the lock let go, and the recording not taken up again by this page. */
function giveUp(id: string, e: Error, release: () => void): void {
  given.add(id);
  useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e });
  release();
}

async function confirm(id: string, release: () => void): Promise<void> {
  try {
    await recordings.store.remove(id);
  } catch (e) {
    giveUp(id, e as Error, release);
    return;
  }
  release();
  await resumeRecordings();
}

/** Take up the oldest recording of this account that no other page is making or reading. */
export async function resumeRecordings(): Promise<void> {
  if (sessions().session) return;
  for (const meta of await recordings.store.list(recordings.accountId())) {
    if (given.has(meta.id)) continue;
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
  let pcm = new Int16Array(0);
  if (!meta.landed) {
    try {
      pcm = await recordings.store.read(meta.id);
    } catch (e) {
      giveUp(meta.id, e as Error, release);
      return;
    }
  }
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
  // Set aside by a new dictation: the answer to a read still on its way lands nowhere, and the recording is taken up later.
  let setAside = false;
  const aside = (): void => {
    setAside = true;
    unfollow();
    sessions().end(token);
    release();
  };
  const discard = (): void => {
    unfollow();
    sessions().end(token);
    void confirm(meta.id, release);
  };
  const token = sessions().begin(meta.target, { stop: () => undefined, cancel: discard, aside });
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
      if (setAside) return;
      sessions().setPhase(token, 'error', `Not read: ${(e as Error).message}`);
      sessions().setControls(token, {
        stop: () => undefined,
        cancel: discard,
        aside,
        retry: () => void read(),
      });
      return;
    }
    if (setAside) return;
    // The words are put where they go first, and only then marked landed and the audio let go.
    try {
      if (words) {
        const target = sessions().session?.target ?? meta.target;
        // Whatever fails from here, these words are in place (or not) and this page does not land them again.
        given.add(meta.id);
        const { newDraft } = landWords(target, words);
        if (newDraft)
          useUiStore.getState().pushError(errorCopy.title('wordsInNewDraft'), {
            detail: 'the input is gone: the words are in a new chat draft',
          });
        await recordings.store.patch(meta.id, { landed: true });
        given.delete(meta.id);
        // Send was pressed: what landed goes as a held turn, the hooks checking it with no composer up.
        if (meta.sendAfter && !newDraft) {
          if (target.draftId !== undefined)
            useUiStore.getState().pushError(errorCopy.title('notSent'), {
              detail: 'The words are in the new-chat draft; open it to send',
            });
          else void sendLandedDraft(target.id);
        }
      } else nothingHeard();
    } catch (e) {
      unfollow();
      sessions().end(token);
      giveUp(meta.id, e as Error, release);
      return;
    }
    unfollow();
    sessions().end(token);
    await confirm(meta.id, release);
  };
  await read();
}
