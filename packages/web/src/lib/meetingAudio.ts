// Meeting audio this browser keeps until the host has it (spec/07 § Meetings). Every clip is written to this browser's
// storage first, then sent; the host writes it to its own disk and lists its number on the meeting's state
// (`audio.received`), and only then does the clip go from here. A clip is sent again when the link or the host comes
// back, when the state shows the host lacks it (it lists a later clip of the same lane but not this one), and when
// the page opens: no timer. A host whose state has no `audio` cannot confirm a clip, so the clip is kept and not
// sent until a host that can has the meeting.

import { create } from 'zustand';
import { errorCopy, type MeetingState } from '@patch/wire';
import { outbox, useChatStore, usePresenceStore } from '@patch/client';
import { getActiveWs } from '../api/ws.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { accountIdOf, loadCredential } from './credential.js';
import { meetingClipStore, type ClipFacts, type HeldClip } from './meetingClipStore.js';

/** What this browser holds for each chat's meeting, for the panel. */
interface Held {
  byChat: Record<string, { clips: number; seconds: number }>;
}
export const useHeldMeetingAudio = create<Held>(() => ({ byChat: {} }));

const mine = (c: ClipFacts): boolean => c.accountId === (accountIdOf(loadCredential()) ?? '');

/** Clips on the wire to the host and not yet receipted: no more than this many at once, so Stop and every other message still get through a slow link. */
export const MAX_CLIPS_IN_FLIGHT = 3;
/** Keys of the clips sent over this link and not yet receipted: not sent again until the link, or that chat's host, comes back. */
const sent = new Set<string>();
/** Chats whose state has been asked for, so a clip waiting to learn what its host keeps asks once. */
const asked = new Set<string>();
let work: Promise<void> = Promise.resolve();

export async function refreshHeld(): Promise<void> {
  const byChat: Held['byChat'] = {};
  for (const c of (await meetingClipStore.facts()).filter(mine)) {
    const h = (byChat[c.chatId] ??= { clips: 0, seconds: 0 });
    h.clips++;
    h.seconds += c.seconds;
  }
  useHeldMeetingAudio.setState({ byChat }, true);
}

const held = (m: MeetingState, c: ClipFacts): boolean =>
  m.audio?.received[`${c.capture}/${c.source}`]?.some(([a, b]) => c.seq >= a && c.seq <= b) ??
  false;

/** The host lists a clip of this clip's lane that was numbered after it, and not this one. */
const laterHeld = (m: MeetingState, c: ClipFacts): boolean =>
  !held(m, c) &&
  (m.audio?.received[`${c.capture}/${c.source}`]?.some(([, b]) => b > c.seq) ?? false);

async function flushNow(): Promise<void> {
  const clips = (await meetingClipStore.facts()).filter(mine);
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
    // A host that has no meeting for the chat is dealt with where its answer arrives (`dropWhenGone`).
    if (m === null) continue;
    if (m.audio && held(m, c)) {
      await meetingClipStore.remove(c);
      sent.delete(c.key);
      continue;
    }
    // A host that cannot say what it holds cannot confirm a clip: it stays here until a host that can has the meeting.
    if (!m.audio) continue;
    // Sent over this link, yet the host lists a later clip of its lane and not this one: it did not keep it.
    if (sent.has(c.key) && laterHeld(m, c)) sent.delete(c.key);
    // A clip for a host that is down takes no place in flight: another host's meeting still sends.
    if (!linked || !hostUp(c.chatId, usePresenceStore.getState())) continue;
    const ws = getActiveWs();
    if (!ws) continue;
    if (sent.has(c.key) || sent.size >= MAX_CLIPS_IN_FLIGHT) continue;
    // Only this clip's audio is read, to send it; another tab may have let it go already.
    const audioBase64 = await meetingClipStore.audio(c.key);
    if (audioBase64 === undefined) continue;
    const base = {
      type: 'meeting.audio' as const,
      chatId: c.chatId,
      source: c.source,
      audioBase64,
      ...(c.speakerName ? { speakerName: c.speakerName } : {}),
      device: c.device,
    };
    try {
      ws.send({
        ...base,
        capture: c.capture,
        seq: c.seq,
        capturedAt: c.capturedAt,
        sentAt: Date.now(),
      });
      sent.add(c.key);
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

async function drop(chatId: string): Promise<ClipFacts[]> {
  const gone = (await meetingClipStore.facts()).filter((c) => c.chatId === chatId && mine(c));
  for (const c of gone) {
    await meetingClipStore.remove(c);
    sent.delete(c.key);
  }
  await refreshHeld();
  return gone;
}

/** Throw away the audio held for one meeting, as the person says. */
export async function discardHeldMeetingAudio(chatId: string): Promise<void> {
  await drop(chatId);
}

/**
 * A host answered that the chat has no meeting. A host answers that only for a meeting that was deleted (here or on
 * another device) or a chat it does not hold: it reads its own disk before it answers, so it is never "not loaded
 * yet". The audio went with the meeting, and the person is told. A chat this page is capturing for is left alone: its
 * start may not have reached the host yet.
 */
/** A Start or Resume for the chat is still waiting to be sent: a host with no meeting yet is not a host with none. */
const startWaiting = (chatId: string): boolean =>
  outbox.list().some((e) => {
    if (e.kind !== 'change' || e.name !== 'meeting.control') return false;
    const b = e.body as { chatId: string; action: string };
    return b.chatId === chatId && (b.action === 'start' || b.action === 'resume');
  });

async function dropWhenGone(chatId: string): Promise<void> {
  if (useMeetingStore.getState().capturingChatId === chatId || startWaiting(chatId)) return;
  const gone = await drop(chatId);
  if (gone.length === 0) return;
  const minutes = Math.max(1, Math.round(gone.reduce((n, c) => n + c.seconds, 0) / 60));
  useUiStore.getState().pushError(errorCopy.title('meetingAudioDropped'), {
    detail: `The meeting is gone, so its ${minutes} min of held audio was dropped.`,
  });
}

/** The clips this device holds of a meeting, as inclusive ranges of numbers per `capture/lane`: what an End tells the host to wait for. */
export async function heldClipRanges(chatId: string): Promise<Record<string, [number, number][]>> {
  const out: Record<string, [number, number][]> = {};
  const mineHere = (await meetingClipStore.facts()).filter((c) => c.chatId === chatId && mine(c));
  for (const c of mineHere.sort((a, b) => a.seq - b.seq)) {
    const ranges = (out[`${c.capture}/${c.source}`] ??= []);
    const last = ranges[ranges.length - 1];
    if (last && c.seq === last[1] + 1) last[1] = c.seq;
    else ranges.push([c.seq, c.seq]);
  }
  return out;
}

/** Minutes of meeting audio on this device that the host does not have yet, for the sign-out question. */
export async function heldMeetingSeconds(): Promise<number> {
  return (await meetingClipStore.facts()).filter(mine).reduce((n, c) => n + c.seconds, 0);
}

const forget = (chatId?: string): void => {
  for (const k of [...sent])
    if (chatId === undefined || k.startsWith(`${chatId}\0`)) sent.delete(k);
  if (chatId === undefined) asked.clear();
  else asked.delete(chatId);
};

/** Whether the host a chat lives on is online, as `s` says. */
function hostUp(chatId: string, s: ReturnType<typeof usePresenceStore.getState>): boolean {
  const hostId = useChatStore.getState().chats[chatId]?.hostId;
  return hostId ? (s.hosts[hostId]?.online ?? false) : s.hostOnline;
}

let started = false;
const unsubscribe: (() => void)[] = [];
/** Once, when the page opens: carry on from what is held, and send again whenever the link or a chat's own host comes back or the state changes. */
export function startMeetingAudio(): void {
  if (started) return;
  started = true;
  unsubscribe.push(
    useMeetingStore.subscribe((s, prev) => {
      if (s.byChat === prev.byChat) return;
      for (const [chatId, m] of Object.entries(s.byChat)) {
        if (m === null && prev.byChat[chatId] !== null) void dropWhenGone(chatId);
      }
      void flushMeetingAudio();
    }),
  );
  unsubscribe.push(
    usePresenceStore.subscribe((s, prev) => {
      if (s.connection !== prev.connection) {
        forget();
        void flushMeetingAudio();
        return;
      }
      // Only a chat's own host coming back (or going) makes its clips go again: another host's update does not.
      let changed = false;
      for (const chatId of Object.keys(useHeldMeetingAudio.getState().byChat)) {
        if (hostUp(chatId, prev) === hostUp(chatId, s)) continue;
        forget(chatId);
        changed = true;
      }
      if (changed) void flushMeetingAudio();
    }),
  );
  void flushMeetingAudio();
}

/** Test seam. */
export function __resetMeetingAudioForTests(): void {
  sent.clear();
  asked.clear();
  work = Promise.resolve();
  started = false;
  for (const off of unsubscribe.splice(0)) off();
  useHeldMeetingAudio.setState({ byChat: {} }, true);
}
