// A page that opens with a recording still on the device takes it up: read it, land its words where the
// dictation was, remove the audio. The words are put in place first and only then marked landed, so a crash
// before the mark reads the recording again and puts the words in twice (which the person can see and delete),
// never none; a crash after it only removes the audio (spec/07 § Nothing said is lost).

import {
  dropUnread,
  hostOfChat,
  keepUnread,
  readFailure,
  samplesToBytes,
  useUnreadReads,
  type RecordingMeta,
  type UnreadState,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { readingOf } from '@patch/wire/recording-pieces';
import {
  followRetargets,
  useDictationSessionStore,
  type DictationTarget,
} from '../stores/dictationSessionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { api } from '../api/rest.js';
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

/** What a page that made a voice note wants told when its recording is sent, or fails to be. */
export interface NoteHooks {
  delivered(text: string): void;
  failed(): void;
}
const noteHooks = new Map<string, NoteHooks>();

/** Tell `hooks` how the voice note kept as recording `id` fares. */
export function watchNote(id: string, hooks: NoteHooks): void {
  noteHooks.set(id, hooks);
}

/** Send a kept voice note: the same note id on every try, so the host takes the turn once. Resolves with the turn's text. */
async function sendNote(meta: RecordingMeta<DictationTarget>): Promise<string> {
  const facts = meta.note!;
  const bytes = samplesToBytes(await recordings.store.read(meta.id), facts.bytes);
  const clip = new Blob([bytes as BlobPart], {
    type: facts.format === 'wav' ? 'audio/wav' : 'audio/mp4',
  });
  const { text } = await api.voiceNote(
    facts.chatId,
    { name: `voice-note.${facts.format}`, source: clip },
    facts.prefix,
    facts.localId,
  );
  return text;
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

/**
 * A voice note has just been kept: send it now by the same road any waiting recording takes. A recording waiting to
 * be read is set aside for it; a dictation still listening has the session, and the note is sent when that ends.
 */
export async function takeUpNow(id: string): Promise<void> {
  sessions().session?.controls.aside?.();
  if (sessions().session) return;
  const meta = (await recordings.store.list(recordings.accountId())).find((m) => m.id === id);
  if (!meta) return;
  const release = await holdRecording(id);
  if (release) await takeUp(meta, release);
}

/** Take up the oldest recording of this account that no other page is making or reading. */
export async function resumeRecordings(): Promise<void> {
  if (sessions().session) return;
  for (const meta of await recordings.store.list(recordings.accountId())) {
    if (given.has(meta.id) || useUnreadReads.getState().reads[meta.id]) continue;
    const release = await holdRecording(meta.id);
    if (release) {
      await takeUp(meta, release);
      return;
    }
  }
}

async function takeUp(
  meta: RecordingMeta<DictationTarget>,
  releaseLock: () => void,
): Promise<void> {
  // Let go once, however many ways there are to end: a read that failed lets go and is taken up again later.
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    releaseLock();
  };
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
  const reading = meta.note ? null : readingOf(pcm);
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
    if (meta.note) {
      // The note is thrown away, not the words typed before it: they go back where they came from.
      noteHooks.delete(meta.id);
      useVoiceStore.getState().restoreComposerText(meta.note.chatId, meta.note.prefix);
    }
    void confirm(meta.id, release);
  };
  const token = sessions().begin(meta.target, { stop: () => undefined, cancel: discard, aside });
  // A chat made from the new-chat draft this was going into: the recording follows it, and so do the words.
  const unfollow = followRetargets(token, (target) => {
    void recordings.store.patch(meta.id, { target });
  });
  // A read that failed is kept for the screens to draw and leaves the way free for the next recording. "Not now" carries
  // on by itself when its host returns; a refusal waits for Retry or Discard.
  const park = (state: UnreadState): void => {
    unfollow();
    sessions().end(token);
    keepUnread({
      id: meta.id,
      label: meta.target.label,
      hostId: hostOfChat(meta.note?.chatId ?? meta.target.id),
      state,
      retry: () => {
        dropUnread(meta.id);
        void resumeRecordings();
      },
      discard: () => {
        dropUnread(meta.id);
        discard();
      },
    });
    release();
  };
  const read = async (): Promise<void> => {
    sessions().setPhase(token, 'transcribing');
    let words = '';
    try {
      if (meta.note) {
        const text = await sendNote(meta);
        if (setAside) return;
        // The server has it: the recording goes, and nothing is landed (the turn arrives in the chat).
        if (text === '') nothingHeard();
        noteHooks.get(meta.id)?.delivered(text);
        noteHooks.delete(meta.id);
        unfollow();
        sessions().end(token);
        await confirm(meta.id, release);
        return;
      }
      words = await transcribeReading(reading!);
    } catch (e) {
      if (setAside) return;
      noteHooks.get(meta.id)?.failed();
      noteHooks.delete(meta.id);
      park(readFailure(e));
      await resumeRecordings();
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
