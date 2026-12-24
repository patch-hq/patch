// Meeting audio this browser keeps until the host has it (spec/07 § Meetings). Every clip is written to this browser's
// storage first, then sent; the host writes it to its own disk and lists its number on the meeting's state
// (`audio.received`), and only then does the clip go from here. A clip is sent again when the link or the host comes
// back, when the state shows the host lacks it, and when the page opens: no timer. A host that does not keep clips
// (its state has no `audio`) is sent today's frames and nothing is kept for it.

import { create } from 'zustand';
import { errorCopy, type MeetingState } from '@patch/wire';
import { usePresenceStore } from '@patch/client';
import { getActiveWs } from '../api/ws.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { accountIdOf, loadCredential } from './credential.js';
import { clipKey, clipSeconds, meetingClipStore, type HeldClip } from './meetingClipStore.js';

/** What this browser holds for each chat's meeting, for the panel. */
interface Held {
  byChat: Record<string, { clips: number; seconds: number }>;
}
export const useHeldMeetingAudio = create<Held>(() => ({ byChat: {} }));

const mine = (c: HeldClip): boolean => c.accountId === (accountIdOf(loadCredential()) ?? '');

/** Clips sent over this link and not yet receipted: not sent again until the link or the host changes. */
const sent = new Set<string>();
/** Chats whose state has been asked for, so a clip waiting to learn what its host keeps asks once. */
const asked = new Set<string>();
let work: Promise<void> = Promise.resolve();

export async function refreshHeld(): Promise<void> {
  const byChat: Held['byChat'] = {};
  for (const c of (await meetingClipStore.all()).filter(mine)) {
    const h = (byChat[c.chatId] ??= { clips: 0, seconds: 0 });
    h.clips++;
    h.seconds += clipSeconds(c);
  }
  useHeldMeetingAudio.setState({ byChat }, true);
}

const held = (m: MeetingState, c: HeldClip): boolean =>
  m.audio?.received[`${c.capture}/${c.source}`]?.some(([a, b]) => c.seq >= a && c.seq <= b) ??
  false;

async function flushNow(): Promise<void> {
  const clips = (await meetingClipStore.all()).filter(mine);
  const linked = usePresenceStore.getState().connection === 'connected';
  for (const c of clips) {
    const m = useMeetingStore.getState().byChat[c.chatId];
    if (m === undefined) {
      // Not known yet what this chat's host keeps: ask once, and wait.
      if (linked && !asked.has(c.chatId)) {
        asked.add(c.chatId);
        getActiveWs()?.send({ type: 'meeting.get_request', chatId: c.chatId });
      }
      continue;
    }
    if (m === null) continue;
    if (m.audio && held(m, c)) {
      await meetingClipStore.remove(c);
      sent.delete(clipKey(c));
      continue;
    }
    if (!linked) continue;
    const ws = getActiveWs();
    if (!ws) continue;
    const base = {
      type: 'meeting.audio' as const,
      chatId: c.chatId,
      source: c.source,
      audioBase64: c.audioBase64,
      ...(c.speakerName ? { speakerName: c.speakerName } : {}),
      device: c.device,
    };
    if (!m.audio) {
      // A host that keeps no clips is sent today's frame, and nothing is kept for it.
      try {
        ws.send(base);
        await meetingClipStore.remove(c);
      } catch (e) {
        console.warn(`meeting audio: not sent yet: ${(e as Error).message}`);
      }
      continue;
    }
    if (sent.has(clipKey(c))) continue;
    try {
      ws.send({ ...base, capture: c.capture, seq: c.seq, capturedAt: c.capturedAt });
      sent.add(clipKey(c));
    } catch (e) {
      console.warn(`meeting audio: not sent yet: ${(e as Error).message}`);
    }
  }
  await refreshHeld();
}

/** Send what is held that the host does not have, and let go of what it has. Runs one at a time. */
export function flushMeetingAudio(): Promise<void> {
  work = work.then(flushNow).catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e });
  });
  return work;
}

/**
 * Keep a clip, then send it. Rejects when the browser will not keep it: the caller says so, and the meeting's
 * listening stops, because a clip that is not kept is a clip that can be lost.
 */
export async function keepMeetingClip(clip: HeldClip): Promise<void> {
  await meetingClipStore.put(clip);
  await flushMeetingAudio();
}

/** Throw away the audio held for one meeting, as the person says. */
export async function discardHeldMeetingAudio(chatId: string): Promise<void> {
  for (const c of (await meetingClipStore.all()).filter((c) => c.chatId === chatId && mine(c))) {
    await meetingClipStore.remove(c);
    sent.delete(clipKey(c));
  }
  await refreshHeld();
}

/** Minutes of meeting audio on this device that the host does not have yet, for the sign-out question. */
export async function heldMeetingSeconds(): Promise<number> {
  return (await meetingClipStore.all()).filter(mine).reduce((n, c) => n + clipSeconds(c), 0);
}

let started = false;
/** Once, when the page opens: carry on from what is held, and send again whenever the link or a host comes back or the state changes. */
export function startMeetingAudio(): void {
  if (started) return;
  started = true;
  useMeetingStore.subscribe((s, prev) => {
    if (s.byChat !== prev.byChat) void flushMeetingAudio();
  });
  usePresenceStore.subscribe((s, prev) => {
    if (
      s.connection === prev.connection &&
      s.hostOnline === prev.hostOnline &&
      s.hosts === prev.hosts
    )
      return;
    sent.clear();
    asked.clear();
    void flushMeetingAudio();
  });
  void flushMeetingAudio();
}

/** Test seam. */
export function __resetMeetingAudioForTests(): void {
  sent.clear();
  asked.clear();
  work = Promise.resolve();
  started = false;
  useHeldMeetingAudio.setState({ byChat: {} }, true);
}
