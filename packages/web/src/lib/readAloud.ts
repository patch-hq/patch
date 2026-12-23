// Reading messages aloud in the browser: the shared store, with an audio element as its player.
// The element lives in the page while a clip plays so audioHold can pause and resume it.

import { createReadAloud, type ClipPlayer } from '@patch/client';

const CLIP_CHARS = 600;

function audioPlayer(): ClipPlayer {
  let current: { audio: HTMLAudioElement; url: string } | null = null;
  const release = (): void => {
    if (current === null) return;
    const { audio, url } = current;
    current = null;
    audio.pause();
    audio.remove();
    URL.revokeObjectURL(url);
  };
  return {
    play(wav) {
      release();
      const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      const audio = new Audio(url);
      audio.hidden = true;
      document.body.append(audio);
      const mine = { audio, url };
      current = mine;
      const settle = (): void => {
        if (current === mine) release();
      };
      return new Promise<void>((resolve, reject) => {
        audio.onended = () => {
          settle();
          resolve();
        };
        audio.onerror = () => {
          settle();
          reject(new Error('The browser could not play the voice'));
        };
        audio.play().catch((e: unknown) => {
          settle();
          reject(e);
        });
      });
    },
    stop: release,
  };
}

export const useReadAloud = createReadAloud(audioPlayer(), CLIP_CHARS);
