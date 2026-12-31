// The sound file playing from a chat (spec/15 § Chat detail). One at a time: starting another, a
// message read aloud or a call ends it.

import type { VideoPlayer } from 'expo-video';
import { createAccountStore } from '@patch/client';
import { openMediaPlayer } from './mediaPlayer';
import { useReadAloud } from './readAloud';
import { localUriFor } from './servedFile';

export interface Sound {
  /** The server path of the file, which names it. */
  url: string;
  phase: 'loading' | 'playing' | 'paused' | 'failed';
  /** Seconds played. */
  at: number;
  /** Seconds in all; 0 until the file has been read. */
  length: number;
}

interface SoundFileState {
  sound: Sound | null;
  start(url: string, name: string): void;
  pause(): void;
  resume(): void;
  seek(seconds: number): void;
  stop(): void;
}

const PROGRESS_SECONDS = 0.25;

let player: VideoPlayer | null = null;

function release(): void {
  player?.release();
  player = null;
}

export const useSoundFile = createAccountStore<SoundFileState>((set, get) => {
  const update = (change: Partial<Sound>): void =>
    set(({ sound }) => (sound === null ? {} : { sound: { ...sound, ...change } }));

  const fail = (url: string, e: Error): void => {
    console.error(`Could not play ${url}`, e);
    release();
    update({ phase: 'failed' });
  };

  const open = (uri: string, url: string, name: string): void => {
    const p = openMediaPlayer(
      { uri, metadata: { title: name } },
      { ended: () => get().stop(), failed: (e) => fail(url, e) },
    );
    player = p;
    p.timeUpdateEventInterval = PROGRESS_SECONDS;
    p.addListener('timeUpdate', ({ currentTime }) => update({ at: currentTime }));
    p.addListener('sourceLoad', ({ duration }) => update({ length: duration }));
    p.addListener('playingChange', ({ isPlaying }) => {
      if (isPlaying) update({ phase: 'playing' });
      else if (p.status === 'readyToPlay') update({ phase: 'paused' });
    });
    p.play();
  };

  return {
    sound: null,
    start(url, name) {
      release();
      useReadAloud.getState().stop();
      const sound: Sound = { url, phase: 'loading', at: 0, length: 0 };
      set({ sound });
      const wanted = (): boolean => get().sound === sound;
      localUriFor(url).then(
        (uri) => wanted() && open(uri, url, name),
        (e: Error) => wanted() && fail(url, e),
      );
    },
    pause() {
      player?.pause();
      update({ phase: 'paused' });
    },
    resume: () => player?.play(),
    seek(seconds) {
      if (player === null) return;
      player.currentTime = seconds;
      update({ at: seconds });
    },
    stop: () => set({ sound: null }),
  };
});

useSoundFile.subscribe(({ sound }) => {
  if (sound === null) release();
});

useReadAloud.subscribe(({ speaking }) => {
  if (speaking !== null) useSoundFile.getState().stop();
});
