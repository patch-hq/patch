// Dictation for the note boxes inside a Pad's frame (spec/07 § Dictation into
// the composer — a Pad's notes; spec/14 § Pads). The frame (public/editor.js)
// asks; this module records and reads the words and hands them back.
//
// It lives at module level, NOT in the pane, because the pane goes away when the
// user opens another page — and a dictation that dies with its pane loses every
// word said so far. The recording, its live words and the controls to finish or
// discard it sit in the dictation session store; the pane only binds the frame
// it currently has, so words are delivered to the frame when there is one and
// held for the next one when there is not. Nothing dictated is dropped:
//   - a failed read of a recording keeps the recording, for Retry;
//   - a failed finish on a live engine keeps the words heard live;
//   - words with nobody to take them wait for the Pad's frame to come back.

import { api } from '../api/rest.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { errorCopy } from '@patch/wire';
import { ownDictationEngine } from './ownDictation.js';
import { startDictationPreview, type DictationPreview } from './dictationPreview.js';
import { startLocalDictationPreview } from './localDictationPreview.js';
import { startRecording, type VoiceRecording } from './voiceRecorder.js';

export type PadDictationAction = 'start' | 'stop' | 'cancel' | 'retry';

type FrameMessage =
  | { type: 'pad:dictation'; status: 'done'; text: string }
  | { type: 'pad:dictation'; status: 'error'; message: string };

interface Active {
  padId: string;
  chatId: string;
  token: number;
  rec: VoiceRecording | null;
  preview: DictationPreview | null;
  streaming: boolean;
  lastPartial: string;
  /** The recording, once stopped and not yet read — what Retry reads again. */
  clip: Blob | null;
  /** Stop was asked before the microphone finished opening. */
  stopAsked: boolean;
  stopped: boolean;
  cancelled: boolean;
}

let active: Active | null = null;
const frames = new Map<string, (m: FrameMessage) => void>();
/** Words that landed while the Pad had no frame on screen, per Pad. */
const waiting = new Map<string, string[]>();

const sessions = () => useDictationSessionStore.getState();

// Whether the Pad's note box can be seen: its frame is bound, the frame is on
// screen, and the note box being dictated into is inside the frame's viewport.
// The frame and the note report the last two; both are true until they say.
const frameInView = new Map<string, boolean>();
const noteInView = new Map<string, boolean>();

function targetVisible(padId: string): boolean {
  return frames.has(padId) && frameInView.get(padId) !== false && noteInView.get(padId) !== false;
}

function refreshVisible(padId: string): void {
  if (active?.padId === padId) sessions().setVisible(active.token, targetVisible(padId));
}

/** The Pad's frame element came into view or left it (PadPane). */
export function setPadFrameInView(padId: string, visible: boolean): void {
  frameInView.set(padId, visible);
  refreshVisible(padId);
}

/** The note box being dictated into came into view or left the frame's viewport. */
export function setPadNoteInView(padId: string, visible: boolean): void {
  noteInView.set(padId, visible);
  refreshVisible(padId);
}

/** The pane's frame for `padId` is up; messages for the Pad go through `post`. Returns the unbind. */
export function bindPadFrame(padId: string, post: (m: FrameMessage) => void): () => void {
  frames.set(padId, post);
  refreshVisible(padId);
  return () => {
    if (frames.get(padId) === post) frames.delete(padId);
    refreshVisible(padId);
  };
}

/** The frame has loaded: hand it any words that were waiting for it. */
export function deliverWaitingPadWords(padId: string): void {
  const post = frames.get(padId);
  const words = waiting.get(padId);
  if (!post || !words) return;
  waiting.delete(padId);
  post({ type: 'pad:dictation', status: 'done', text: words.join(' ') });
}

function land(padId: string, text: string): void {
  const post = frames.get(padId);
  if (post) post({ type: 'pad:dictation', status: 'done', text });
  else waiting.set(padId, [...(waiting.get(padId) ?? []), text]);
}

function finishSession(a: Active): void {
  a.preview?.stop();
  if (active === a) active = null;
  sessions().end(a.token);
}

function problem(a: Active, message: string, clip: boolean): void {
  useUiStore.getState().pushError(errorCopy.failed('dictation'), { detail: message });
  frames.get(a.padId)?.({ type: 'pad:dictation', status: 'error', message });
  if (clip) {
    // The recording is kept: Retry reads it again. The pop-up stays up.
    sessions().setPhase(a.token, 'error', message);
    return;
  }
  finishSession(a);
}

async function read(a: Active): Promise<void> {
  const store = sessions();
  store.setPhase(a.token, 'transcribing');
  try {
    let text: string;
    if (a.streaming) {
      // NO FALLBACK: a live stream that is gone fails the dictation; the clip
      // is not read by another engine.
      if (!a.preview) throw new Error('the live dictation never opened');
      text = (await a.preview.finish()).trim();
    } else {
      if (!a.clip) throw new Error('nothing was recorded');
      text = (await api.voiceTranscribe({ name: 'voice.wav', source: a.clip })).transcript.trim();
    }
    if (a.cancelled) return;
    if (!text) {
      problem(a, 'nothing was heard', false);
      return;
    }
    land(a.padId, text);
    finishSession(a);
  } catch (e) {
    if (a.cancelled) return;
    const heard = a.lastPartial.trim();
    if (heard) {
      // The final never came, but the words heard live did: they are the
      // user's words, so they land (editable), and the failure is still shown.
      land(a.padId, heard);
      problem(a, (e as Error).message, false);
      return;
    }
    problem(a, (e as Error).message, !a.streaming && a.clip !== null);
  }
}

async function stop(a: Active): Promise<void> {
  if (a.stopped) return;
  if (!a.rec) {
    a.stopAsked = true; // the microphone is still opening
    return;
  }
  const rec = a.rec;
  a.rec = null;
  a.stopped = true;
  sessions().setPhase(a.token, 'transcribing');
  try {
    a.clip = await rec.stop();
  } catch (e) {
    problem(a, (e as Error).message, false);
    return;
  }
  await read(a);
}

function cancel(a: Active): void {
  a.cancelled = true;
  a.rec?.cancel();
  a.rec = null;
  finishSession(a);
}

async function start(padId: string, chatId: string, label: string): Promise<void> {
  if (active) return;
  const a: Active = {
    padId,
    chatId,
    token: 0,
    rec: null,
    preview: null,
    streaming: false,
    lastPartial: '',
    clip: null,
    stopAsked: false,
    stopped: false,
    cancelled: false,
  };
  active = a;
  a.token = sessions().begin(
    { kind: 'pad', id: padId, label },
    {
      stop: () => void stop(a),
      cancel: () => cancel(a),
      retry: () => void read(a),
    },
  );
  noteInView.delete(padId);
  sessions().setVisible(a.token, targetVisible(padId));
  try {
    const rec = await startRecording();
    if (a.cancelled) {
      rec.cancel();
      return;
    }
    a.rec = rec;
    sessions().setPhase(a.token, 'listening');
    const engine = ownDictationEngine(usePreferencesStore.getState().preferences);
    a.streaming =
      engine === 'deepgram' || engine === 'elevenlabs' || engine === 'host' || engine === 'local';
    try {
      const open = engine === 'local' ? startLocalDictationPreview : startDictationPreview;
      a.preview = open(chatId, {
        onPartial: (text) => {
          a.lastPartial = text;
          sessions().setPartial(a.token, text);
        },
        // Live words are optional beside the recording; a streaming engine's
        // failure surfaces when its finish rejects (spec/07 § Dictation into
        // the composer).
        onPreviewError: (m) => console.error(`[patch-voice] no live words: ${m}`),
      });
      rec.onPcm((pcm) => a.preview?.push(pcm));
    } catch (e) {
      a.preview = null;
      console.error(`[patch-voice] no live words: ${(e as Error).message}`);
    }
    if (a.stopAsked) await stop(a);
  } catch (e) {
    if (a.cancelled) return;
    problem(a, (e as Error).message, false);
  }
}

/** What the frame asked for. `label` names the Pad in the pop-up. */
export function padDictation(
  padId: string,
  chatId: string,
  label: string,
  action: PadDictationAction,
): void {
  if (action === 'start') {
    void start(padId, chatId, label);
    return;
  }
  if (!active || active.padId !== padId) return;
  if (action === 'stop') void stop(active);
  else if (action === 'cancel') cancel(active);
  else void read(active);
}
