// Read a message aloud in the host's AI voice (spec/07 § Read aloud).
//
// The chat's host speaks the text with the voice engine Settings chose (Kokoro,
// ElevenLabs...) and returns a WAV clip; the phone plays it with expo-video as
// a media session, so Android shows a normal media notification (play/pause,
// seek) and the lock screen and headphone buttons control it. The phone's basic
// built-in voice is never used.
//
// "Read everything" is a per-device switch (MMKV): while on, each new settled
// assistant reply is spoken as it arrives. The speed is a per-device setting.
// NO FALLBACK: a host that cannot speak reaches the error toast.

import { createVideoPlayer, type VideoPlayer } from 'expo-video';
import * as FileSystem from 'expo-file-system/legacy';
import { create } from 'zustand';
import { api } from '../api/rest';
import { store } from './credential';
import { useUiStore } from '../stores/uiStore';
import { errorCopy } from '@patch/wire';

const READ_ALL_KEY = 'patch.readAll';
const RATE_KEY = 'patch.readRate';

/** The speeds the speed control cycles through. */
export const READ_RATES = [1, 1.25, 1.5, 2] as const;

function loadRate(): number {
  const saved = store().getNumber(RATE_KEY);
  return saved !== undefined && (READ_RATES as readonly number[]).includes(saved) ? saved : 1;
}

/** Markdown source to something worth hearing: no fences, link urls or marks. */
export function plainSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' code block. ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A message key is `<chatId>:<seq>`; the chat is what the host is asked through. */
export function chatIdOfKey(key: string): string {
  const at = key.lastIndexOf(':');
  if (at <= 0) throw new Error(`Cannot read aloud: "${key}" is not a chat message key`);
  return key.slice(0, at);
}

interface ReadAloudState {
  /** The key of the message being read (or being fetched), or null. */
  speaking: string | null;
  /** True while the host is still producing the clip. */
  loading: boolean;
  readAll: boolean;
  /** Playback speed, one of READ_RATES. */
  rate: number;
  /** `quiet`: a background read (Read everything) that logs a failure instead of showing it. */
  speak(key: string, markdown: string, opts?: { quiet?: boolean }): void;
  stop(): void;
  setReadAll(on: boolean): void;
  /** Set the speed (one of READ_RATES), applying it to a clip already playing. */
  setRate(rate: number): void;
}

let player: VideoPlayer | null = null;
let clipUri: string | null = null;
/** Bumped by every speak/stop so a late clip for a replaced request is dropped. */
let generation = 0;

function release(): void {
  if (player !== null) {
    player.release();
    player = null;
  }
  if (clipUri !== null) {
    void FileSystem.deleteAsync(clipUri, { idempotent: true });
    clipUri = null;
  }
}

function toast(message: string): void {
  useUiStore.getState().pushError(errorCopy.failed('read aloud'), { detail: message });
}

export const useReadAloud = create<ReadAloudState>((set, get) => ({
  speaking: null,
  loading: false,
  readAll: store().getBoolean(READ_ALL_KEY) === true,
  rate: loadRate(),
  speak(key, markdown, opts) {
    const text = plainSpeech(markdown);
    if (text === '') throw new Error('Nothing to read in that message');
    const chatId = chatIdOfKey(key);
    release();
    const mine = ++generation;
    set({ speaking: key, loading: true });
    const fail = (message: string): void => {
      if (generation !== mine) return;
      release();
      set({ speaking: null, loading: false });
      if (opts?.quiet === true) console.error(`[read-aloud] background read skipped: ${message}`);
      else toast(message);
    };
    void (async () => {
      const base64 = await api.ttsClip(chatId, text);
      if (generation !== mine) return;
      const uri = `${FileSystem.cacheDirectory ?? ''}read-aloud-${mine}.wav`;
      await FileSystem.writeAsStringAsync(uri, base64, {
        encoding: FileSystem.EncodingType.Base64,
      });
      if (generation !== mine) {
        void FileSystem.deleteAsync(uri, { idempotent: true });
        return;
      }
      clipUri = uri;
      const p = createVideoPlayer({ uri });
      player = p;
      // The media session: the notification, lock screen and headphone buttons.
      p.showNowPlayingNotification = true;
      p.staysActiveInBackground = true;
      p.audioMixingMode = 'doNotMix';
      p.playbackRate = get().rate;
      p.preservesPitch = true;
      p.addListener('playToEnd', () => {
        if (generation !== mine) return;
        release();
        set({ speaking: null, loading: false });
      });
      p.addListener('statusChange', ({ status, error }) => {
        if (status === 'error') fail(error?.message ?? 'the clip would not play');
      });
      set({ loading: false });
      p.play();
    })().catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
  },
  stop() {
    generation++;
    release();
    set({ speaking: null, loading: false });
  },
  setReadAll(on) {
    store().set(READ_ALL_KEY, on);
    if (!on && get().speaking !== null) get().stop();
    set({ readAll: on });
  },
  setRate(next) {
    if (!(READ_RATES as readonly number[]).includes(next)) {
      throw new Error(`unknown read-aloud speed: ${next}`);
    }
    store().set(RATE_KEY, next);
    if (player !== null) player.playbackRate = next;
    set({ rate: next });
  },
}));

/** Speak, surfacing a thrown failure as an error toast. */
export function speakOrToast(key: string, markdown: string): void {
  try {
    useReadAloud.getState().speak(key, markdown);
  } catch (e) {
    toast((e as Error).message);
  }
}
