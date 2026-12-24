// meetingControl — what the Meeting button, the panel and the action cards do.
// Capture is acquired BEFORE the host is told to start, so a denied mic never
// leaves a live meeting that hears nothing.

import { changeNow, requirePreferences } from '@patch/client';
import { SpeakerLog } from './speakerLog.js';
import {
  DEFAULT_MEETING_SETTINGS,
  meetingElapsedMs,
  type MeetingAction,
  type MeetingState,
  type MeetingNotesOp,
  type MeetingSettings,
  type MeetingWriteup,
  errorCopy,
  type ErrorTitle,
} from '@patch/wire';
import type { MeetingEngine } from '@patch/wire/audio';
import { directCallVadSettings } from '@patch/wire/silero-vad';
import { getActiveWs } from '../api/ws.js';
import { addMeetingNote, editMeetingNote } from './meetingNotes.js';
import { getDesktopBridge, type PatchDesktopBridge } from './desktopBridge.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useSpeechSetupStore } from '../stores/speechSetupStore.js';
import {
  startMeetingCapture,
  type MeetingCapture,
  type MeetingCaptureDeps,
  type MeetingSources,
  type PcmFeed,
} from './meetingCapture.js';

import { deviceLabel } from './deviceLabel.js';
import { accountIdOf, loadCredential } from './credential.js';
import { discardHeldMeetingAudio, heldClipRanges, keepMeetingClip } from './meetingAudio.js';

let capture: MeetingCapture | null = null;
/** Clips being kept; a stop waits for them. */
let puts: Promise<void> = Promise.resolve();

// The host refused the start for want of speech: capture was opened ahead of the
// request, so close it. The prompt starts the meeting again once a route works.
useSpeechSetupStore.subscribe((s, prev) => {
  if (s.request !== null && prev.request === null) void stopCapture();
});

const SETTINGS_KEY = 'patch.meeting.liveness';
const RECORD_KEY = 'patch.meeting.record-raw';

/** Opt-in: save the raw mic, cleaned mic and system lanes of the next meeting to disk (desktop app only). */
export function getRecordRaw(): boolean {
  return localStorage.getItem(RECORD_KEY) === '1';
}
export function setRecordRaw(on: boolean): void {
  if (on) localStorage.setItem(RECORD_KEY, '1');
  else localStorage.removeItem(RECORD_KEY);
}

/** Named speeds for the live notes: [label, clip seconds, analysis seconds]. */
export const MEETING_SPEEDS: Record<string, MeetingSettings & { label: string }> = {
  fast: { label: 'Fast', clipSeconds: 3, analyseSeconds: 8 },
  normal: { label: 'Normal', ...DEFAULT_MEETING_SETTINGS },
  slow: { label: 'Slow (cheaper)', clipSeconds: 15, analyseSeconds: 30 },
};

/** The speeds as they stand now: Normal's analysis interval is the account setting. */
export function meetingSpeeds(): Record<string, MeetingSettings & { label: string }> {
  return {
    ...MEETING_SPEEDS,
    normal: {
      ...MEETING_SPEEDS['normal']!,
      analyseSeconds: requirePreferences().meetingAnalyseSeconds,
    },
  };
}

export function getMeetingSpeed(): string {
  const v = localStorage.getItem(SETTINGS_KEY);
  return v !== null && v in MEETING_SPEEDS ? v : 'normal';
}

function speedSettings(speed: string): MeetingSettings {
  const { clipSeconds, analyseSeconds } = meetingSpeeds()[speed]!;
  return { clipSeconds, analyseSeconds };
}

/** Remember the choice and apply it to the running meeting. */
export function setMeetingSpeed(chatId: string, speed: string): void {
  if (!(speed in MEETING_SPEEDS)) throw new Error(`unknown meeting speed ${speed}`);
  localStorage.setItem(SETTINGS_KEY, speed);
  const settings = speedSettings(speed);
  capture?.setClipSeconds(settings.clipSeconds);
  changeNow('meeting.control', { chatId, action: 'tune', settings });
}

/** Change who transcribes this meeting; its other settings stay as they are. */
export function setMeetingEngine(
  chatId: string,
  current: MeetingSettings | undefined,
  engine: MeetingEngine,
): void {
  const base = current ?? speedSettings(getMeetingSpeed());
  changeNow('meeting.control', {
    chatId,
    action: 'tune',
    settings: { clipSeconds: base.clipSeconds, analyseSeconds: base.analyseSeconds, engine },
  });
}

function ws(): NonNullable<ReturnType<typeof getActiveWs>> {
  const w = getActiveWs();
  if (!w) throw new Error('Not connected to the server');
  return w;
}

const speakerLog = new SpeakerLog();
let stopSpeakerWatch: (() => void) | null = null;

/** How long the call app may go without showing a single participant before the meeting says so. */
export const NO_PARTICIPANTS_AFTER_MS = 90_000;

/** Seconds of 16 kHz mono PCM16 in a WAV clip (44-byte header). */
function wavSeconds(wavBytes: number): number {
  return Math.max(0, wavBytes - 44) / 2 / 16000;
}

/** Ask the shell who is lit up on the call. A failure is shown, and the meeting carries on with "Them". */
function watchSpeakers(bridge: PatchDesktopBridge): void {
  if (!bridge.startMeetingSpeakers || !bridge.onMeetingSpeakers) return;
  speakerLog.clear();
  let sawParticipants = false;
  const noParticipants = setTimeout(() => {
    if (sawParticipants) return;
    useUiStore
      .getState()

      .pushError(errorCopy.title('speakerNamesOff'), {
        detail:
          'No call participants found. Open the call window and allow Patch in Privacy & Security.',
      });
  }, NO_PARTICIPANTS_AFTER_MS);
  const offSpeakers = bridge.onMeetingSpeakers(({ participants, speaking }) => {
    if (participants.length > 0) sawParticipants = true;
    speakerLog.record(speaking, Date.now());
  });
  const offFailed = bridge.onMeetingSpeakersFailed?.(({ message }) =>
    useUiStore.getState().pushError(errorCopy.title('speakerNamesOff'), { detail: message }),
  );
  stopSpeakerWatch = () => {
    clearTimeout(noParticipants);
    offSpeakers();
    offFailed?.();
    bridge.stopMeetingSpeakers?.();
  };
  bridge.startMeetingSpeakers();
}

/**
 * Mic always; system audio too on the desktop app, through its native helper.
 * `names: false` is Tom starting without Accessibility: no speaker watch, so no
 * error about it either.
 */
export async function acquireSources(opts: { names?: boolean } = {}): Promise<MeetingSources> {
  const bridge = getDesktopBridge();
  if (!bridge) return { mic: true };
  try {
    if (!bridge.startSystemAudio || !bridge.onSystemAudio) {
      throw new Error('this desktop app is too old to hear the call. Update Patch');
    }
    await bridge.startSystemAudio();
    if (opts.names !== false) watchSpeakers(bridge);
    return { mic: true, system: systemFeed(bridge) };
  } catch (err) {
    throw new Error(`System audio unavailable: ${(err as Error).message}`);
  }
}

/** The shell's PCM bytes as a feed. Stopping it stops the helper. */
function systemFeed(bridge: PatchDesktopBridge): PcmFeed {
  return {
    subscribe(onPcm) {
      const offPcm = bridge.onSystemAudio!((bytes) => {
        // Whole samples only (the shell aligns them); copy so the view is 2-byte aligned.
        const copy = bytes.slice(0, bytes.byteLength - (bytes.byteLength % 2));
        onPcm(new Int16Array(copy.buffer, copy.byteOffset, copy.byteLength / 2));
      });
      const offFailed = bridge.onSystemAudioFailed?.(({ message }) => {
        void stopCapture();
        useUiStore
          .getState()
          .pushError(errorCopy.title('meetingAudioStopped'), { detail: message });
      });
      return () => {
        offPcm();
        offFailed?.();
      };
    },
    stop() {
      bridge.stopSystemAudio?.();
    },
  };
}

/** The recording tap when opted in. No desktop shell to write the files is an error, not a skip. */
function rawTap(): Pick<MeetingCaptureDeps, 'onRaw'> {
  if (!getRecordRaw()) return {};
  const bridge = getDesktopBridge();
  if (!bridge?.recordMeetingChunk) {
    throw new Error('Raw recording needs the desktop app. Turn it off or update Patch');
  }
  return {
    onRaw: (lane, pcm) =>
      bridge.recordMeetingChunk!(lane, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)),
  };
}

/** Silero VAD's settings: the ones a direct call and dictation use (Settings → Voice calls → Speech detection). */
function meetingSpeech(): { threshold: number; minSpeechMs: number } {
  const { threshold, minSpeechMs } = directCallVadSettings(requirePreferences());
  return { threshold, minSpeechMs };
}

async function beginCapture(chatId: string, opts: { names?: boolean } = {}): Promise<void> {
  // 'new' is the new-chat screen's placeholder, not a chat: no host owns it, so
  // the server would drop every control frame and clip sent for it.
  if (chatId === 'new') throw new Error('Send a first message to create the chat, then start it');
  const sources = await acquireSources(opts);
  // One run of the microphone: its clips are numbered from 0 in each lane, which is what makes a clip sent again the same clip.
  const captureId = crypto.randomUUID();
  const seqs = { mic: 0, system: 0 };
  try {
    capture = await startMeetingCapture(
      sources,
      (source, audioBase64) => {
        // Who was lit up for most of the stretch this clip covers.
        const now = Date.now();
        const speakerName =
          source === 'system'
            ? speakerLog.dominant(now - wavSeconds(audioBase64.length * 0.75) * 1000, now)
            : undefined;
        // Kept before it is sent, and only let go when the host has it (lib/meetingAudio.ts).
        puts = puts.then(() =>
          keepMeetingClip({
            accountId: accountIdOf(loadCredential()) ?? '',
            chatId,
            capture: captureId,
            source,
            seq: seqs[source]++,
            capturedAt: now,
            ...(speakerName ? { speakerName } : {}),
            device: deviceLabel(),
            audioBase64,
          }).catch((err: Error) => {
            // A clip that cannot be kept is a clip that can be lost: said, and listening stops.
            useUiStore.getState().pushError(errorCopy.title('noRoomToRecord'), { detail: err });
            void stopCapture();
          }),
        );
      },
      {
        clipSeconds: speedSettings(getMeetingSpeed()).clipSeconds,
        speech: meetingSpeech(),
        onVadError: (err) => {
          void stopCapture();
          report(errorCopy.title('meetingAudioStopped'), err);
        },
        // A long silence from the far end: the call is over.
        onSilence: () => endMeeting(chatId),
        onMicError: (err) =>
          useUiStore.getState().pushError(errorCopy.title('micFailed'), { detail: err }),
        ...rawTap(),
      },
    );
  } catch (err) {
    sources.system?.stop();
    throw err;
  }
  useMeetingStore.getState().setCapturing(chatId);
}

function report(title: ErrorTitle, err: unknown): void {
  useUiStore.getState().pushError(title, { detail: err as Error });
}

export async function startMeeting(chatId: string, opts: { names?: boolean } = {}): Promise<void> {
  try {
    await beginCapture(chatId, opts);
    changeNow('meeting.control', {
      chatId,
      action: 'start',
      at: Date.now(),
      settings: speedSettings(getMeetingSpeed()),
    });
  } catch (err) {
    void stopCapture();
    report(errorCopy.title('meetingNotStarted'), err);
  }
}

/** Re-attach this surface's audio to a meeting the host still has running. */
export async function listenHere(chatId: string): Promise<void> {
  try {
    await beginCapture(chatId);
  } catch (err) {
    report(errorCopy.title('micFailed'), err);
  }
}

/** Show `name` for a `Them N` voice, e.g. once Tom has recognised who it is. */
export function nameMeetingVoice(chatId: string, voice: number, name: string): void {
  changeNow('meeting.control', { chatId, action: 'name_voice', voice, name });
}

export function pauseMeeting(chatId: string): void {
  capture?.setPaused(true);
  changeNow('meeting.control', { chatId, action: 'pause', at: Date.now() });
}

export function resumeMeeting(chatId: string): void {
  capture?.setPaused(false);
  changeNow('meeting.control', { chatId, action: 'resume', at: Date.now() });
}

/** Reopens a meeting that has ended: starts listening again here, then the host goes live. */
export async function resumeEndedMeeting(chatId: string): Promise<void> {
  try {
    await beginCapture(chatId);
    changeNow('meeting.control', { chatId, action: 'resume', at: Date.now() });
  } catch (err) {
    void stopCapture();
    report(errorCopy.title('meetingNotResumed'), err);
  }
}

/** Flushes the last audio first, so it reaches the host ahead of `end`. */
export function endMeeting(chatId: string): void {
  void stopCapture().then(async () => {
    // A host that keeps clips is told which this device still holds: it finishes the notes once it has them all.
    const held = useMeetingStore.getState().byChat[chatId]?.audio
      ? await heldClipRanges(chatId)
      : undefined;
    changeNow('meeting.control', {
      chatId,
      action: 'end',
      at: Date.now(),
      ...(held ? { held, device: deviceLabel() } : {}),
    });
  });
}

/** Throw away what this device holds of one meeting's audio; an ended meeting still waiting for it is told, and finishes without. */
export async function discardMeetingAudio(chatId: string): Promise<void> {
  await discardHeldMeetingAudio(chatId);
  if (useMeetingStore.getState().byChat[chatId]?.status === 'ended') {
    changeNow('meeting.control', { chatId, action: 'end', held: {} });
  }
}

/** Finish the notes without the audio they are waiting for; it is read into them if it still arrives. */
export function finishMeetingWithoutAudio(chatId: string): void {
  changeNow('meeting.control', { chatId, action: 'end', at: Date.now(), held: {} });
}

/** Read the clips the host holds whose words are not in the record yet. */
export function retryMeetingAudio(chatId: string): void {
  changeNow('meeting.audioRetry', { chatId });
}

/** Removes an ended meeting from the chat; the host answers with `meeting.state` null. */
export function deleteMeeting(chatId: string): void {
  // Deleting the meeting is the person's own choice: what this device still holds of it goes too.
  void discardHeldMeetingAudio(chatId);
  changeNow('meeting.control', { chatId, action: 'delete' });
}

export function decideAction(
  chatId: string,
  actionId: string,
  decision: 'do' | 'chat' | 'dismiss' | 'done' | 'reopen',
): void {
  ws().send({ type: 'meeting.action_request', chatId, actionId, decision });
}

/** Hands someone else's action to a speaker, or `Everyone`. */
export function setActionOwner(chatId: string, actionId: string, owner: string): void {
  ws().send({ type: 'meeting.action_request', chatId, actionId, owner });
}

/** Hands an action to Tom (`mine`), the agent (`agent`) or someone else (`other` with `owner`). */
export function assignAction(
  chatId: string,
  actionId: string,
  kind: MeetingAction['kind'],
  owner?: string,
): void {
  ws().send({
    type: 'meeting.action_request',
    chatId,
    actionId,
    assign: { kind, ...(owner !== undefined ? { owner } : {}) },
  });
}

/** Rewrites an action's text. */
export function setActionTitle(chatId: string, actionId: string, title: string): void {
  ws().send({ type: 'meeting.action_request', chatId, actionId, title });
}

/** An action Tom writes himself. */
export function addAction(
  chatId: string,
  title: string,
  kind: MeetingAction['kind'],
  owner?: string,
): void {
  ws().send({
    type: 'meeting.action_request',
    chatId,
    add: { title, kind, ...(owner !== undefined ? { owner } : {}) },
  });
}

/** The "Research as we go" checkbox. */
export function setMeetingResearch(chatId: string, on: boolean): void {
  ws().send({ type: 'meeting.research_request', chatId, on });
}

/** An edit to the points panel; the host stores it as fixed input and answers with `meeting.state`. */
export function editMeetingNotes(chatId: string, edit: MeetingNotesOp): void {
  ws().send({ type: 'meeting.notes_request', chatId, edit });
}

/** The My notes text; the host stores it with the meeting and answers with `meeting.state`. */
export function saveMyNotes(chatId: string, text: string): void {
  ws().send({ type: 'meeting.my_notes_request', chatId, text });
}

/**
 * Rewrites the notes text and shows it at once; the host stores it and its
 * `meeting.state` echo confirms. Throws when the chat has no meeting.
 */
function writeNotes(chatId: string, next: (m: MeetingState) => string): void {
  const store = useMeetingStore.getState();
  const m = store.byChat[chatId];
  if (!m) throw new Error(`chat ${chatId} has no meeting`);
  const text = next(m);
  saveMyNotes(chatId, text);
  store.apply(chatId, { ...m, myNotes: text });
}

/** A note from the composer's Note mode, timed at this moment of the meeting. */
export function addNote(chatId: string, text: string): void {
  writeNotes(chatId, (m) => addMeetingNote(m.myNotes ?? '', meetingElapsedMs(m, Date.now()), text));
}

/** Rewrites one note in place; empty text removes it. */
export function editNote(chatId: string, index: number, text: string): void {
  writeNotes(chatId, (m) => editMeetingNote(m.myNotes ?? '', index, text));
}

/** The edited final write-up; the host stores it and answers with `meeting.state`. */
export function saveWriteup(chatId: string, writeup: MeetingWriteup): void {
  ws().send({ type: 'meeting.writeup_request', chatId, writeup });
}

export function requestMeeting(chatId: string): void {
  getActiveWs()?.send({ type: 'meeting.get_request', chatId });
}

/** Resolves once the last clips have been delivered. */
function stopCapture(): Promise<void> {
  const stopped = (capture?.stop() ?? Promise.resolve()).then(() => puts);
  void getDesktopBridge()
    ?.endMeetingRecording?.()
    .then((dir) => {
      if (dir) useUiStore.getState().pushNotice('Meeting audio saved', undefined, dir);
    })
    .catch((err: Error) => report(errorCopy.failed('save'), err));
  stopSpeakerWatch?.();
  stopSpeakerWatch = null;
  capture = null;
  useMeetingStore.getState().setCapturing(null);
  return stopped;
}

/** Test seam. */
export function __resetMeetingControlForTests(): void {
  capture = null;
}
