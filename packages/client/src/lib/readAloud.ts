// Reading messages aloud (spec/07 § Read aloud), one store for both surfaces. The server has a
// host speak the text in the account's voice and answers with WAV clips; the surface supplies
// only how a clip is played.

import { useEffect, useRef } from 'react';
import type { StoreApi, UseBoundStore } from 'zustand';
import { createDeviceStore } from '../stores/accountStore.js';
import { errorCopy, TTS_CLIP_MAX_CHARS } from '@patch/wire';
import { loggedOf } from '@patch/wire/rows';
import type { ChatEventEntry } from '../chat/types.js';
import { platform } from '../platform.js';
import { api } from '../rest/index.js';
import { useExperimental, usePreferencesStore } from '../stores/preferencesStore.js';
import { problemText } from '../stores/settingsWrite.js';
import { plainSpeech } from './plainSpeech.js';

const READ_ALL_KEY = 'patch.readAll';
/** A reply counts as new only this long after the host stamped it, so a replay never reads history. */
const FRESH_MS = 60_000;
/** A clip takes no further sentence past this; a longer sentence is a clip of its own. */
const CLIP_CHARS = 150;

export interface ClipPlayer {
  /** Play one clip, the next of the same message unless `stop` came between; settles at its end. */
  play(wav: ArrayBuffer): Promise<void>;
  /** Stop and release everything: called at the end of every message. A `play` cut short need not settle. */
  stop(): void;
}

export interface ReadAloudState {
  /** The key (`<chatId>:<seq>`) of the message being read or fetched, or null. */
  speaking: string | null;
  /** True until the first clip starts. */
  loading: boolean;
  /** Read every new reply as it arrives. Per device. */
  readAll: boolean;
  /** `quiet`: nobody pressed anything, so a failure is logged and not shown. */
  speak(key: string, markdown: string, opts?: { quiet?: boolean }): void;
  stop(): void;
  setReadAll(on: boolean): void;
}

export type ReadAloudStore = UseBoundStore<StoreApi<ReadAloudState>>;

/** The chat a message key belongs to: the one its host is asked through. */
export function chatIdOfKey(key: string): string {
  const at = key.lastIndexOf(':');
  if (at <= 0) throw new Error(`Cannot read aloud: "${key}" is not a chat message key`);
  return key.slice(0, at);
}

/**
 * Cut speech into clips of whole sentences. Clips are short because nothing is heard until the
 * first is made, and a slow host takes half as long to make a clip as the clip lasts.
 */
export function speechClips(text: string): string[] {
  const clips: string[] = [];
  let clip = '';
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (clip !== '' && clip.length + 1 + sentence.length > CLIP_CHARS) {
      clips.push(clip);
      clip = '';
    }
    clip = clip === '' ? sentence : `${clip} ${sentence}`;
    while (clip.length > TTS_CLIP_MAX_CHARS) {
      clips.push(clip.slice(0, TTS_CLIP_MAX_CHARS));
      clip = clip.slice(TTS_CLIP_MAX_CHARS);
    }
  }
  if (clip !== '') clips.push(clip);
  return clips;
}

export function createReadAloud(player: ClipPlayer): ReadAloudStore {
  /** Bumped by every speak and stop, so a late clip for a replaced request is dropped. */
  let generation = 0;
  /** Whether somebody pressed the message being read. Read everything never cuts one off. */
  let pressed = false;
  const store = createDeviceStore<ReadAloudState>(
    "what this device's speaker is saying now",
    (set, get) => ({
      speaking: null,
      loading: false,
      readAll: platform().storage.getString(READ_ALL_KEY) === '1',
      speak(key, markdown, opts) {
        if (opts?.quiet && pressed && get().speaking !== null) return;
        pressed = !opts?.quiet;
        player.stop();
        const mine = ++generation;
        set({ speaking: key, loading: true });
        const read = async (): Promise<void> => {
          const chatId = chatIdOfKey(key);
          const clips = speechClips(plainSpeech(markdown));
          if (clips.length === 0) throw new Error('Nothing to read in that message');
          const fetchClip = (i: number): Promise<ArrayBuffer> => {
            const wav = api.ttsClip(chatId, clips[i]!);
            // Fetched ahead of its turn: a failure is thrown when the turn comes.
            wav.catch(() => undefined);
            return wav;
          };
          let next = fetchClip(0);
          for (let i = 0; i < clips.length; i++) {
            const wav = await next;
            if (generation !== mine) return;
            if (i + 1 < clips.length) next = fetchClip(i + 1);
            set({ loading: false });
            await player.play(wav);
            if (generation !== mine) return;
          }
        };
        read()
          .catch((e: unknown) => {
            if (generation !== mine) return;
            if (opts?.quiet) console.error('Read aloud skipped', e);
            else platform().toast.error(errorCopy.failed('read aloud'), { detail: problemText(e) });
          })
          .finally(() => {
            if (generation === mine) get().stop();
          });
      },
      stop() {
        generation++;
        player.stop();
        set({ speaking: null, loading: false });
      },
      setReadAll(on) {
        platform().storage.set(READ_ALL_KEY, on ? '1' : '0');
        if (!on) get().stop();
        set({ readAll: on });
      },
    }),
  );
  // Off is off: turning the feature on again never resumes Read everything on this device.
  usePreferencesStore.subscribe(({ preferences }) => {
    const { speaking, readAll, setReadAll } = store.getState();
    if (preferences?.experimentalReadAloud === false && (readAll || speaking !== null)) {
      setReadAll(false);
    }
  });
  return store;
}

/**
 * Reads each reply that settles while the chat is mounted, when Read everything is on. Replies in
 * the transcript on arrival are never read, and a live call speaks for itself.
 */
export function useReadEverything(
  store: ReadAloudStore,
  chatId: string,
  timeline: readonly ChatEventEntry[],
  callLive: boolean,
): void {
  const enabled = useExperimental('experimentalReadAloud');
  const readAll = store((s) => s.readAll);
  const seen = useRef<{ chatId: string; seq: number } | null>(null);
  useEffect(() => {
    if (timeline.length === 0) return;
    const before = seen.current?.chatId === chatId ? seen.current.seq : null;
    const replies = loggedOf(timeline).filter(
      (e) => e.kind === 'message' && e.role === 'assistant' && !e.streaming,
    );
    const latest = replies.reduce<(typeof replies)[number] | undefined>(
      (a, e) => (a === undefined || e.seq > a.seq ? e : a),
      undefined,
    );
    seen.current = { chatId, seq: Math.max(before ?? -1, latest?.seq ?? -1) };
    if (!enabled || !readAll || callLive || before === null || latest === undefined) return;
    if (latest.seq <= before || latest.messageAt === undefined) return;
    if (Date.now() - latest.messageAt >= FRESH_MS) return;
    store.getState().speak(`${chatId}:${latest.seq}`, latest.content ?? '', { quiet: true });
  }, [store, timeline, enabled, readAll, callLive, chatId]);
}
