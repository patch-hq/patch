// Reading messages aloud in the browser: the shared store, with an audio element as its player.
// The element lives in the page while a clip plays so audioHold can pause and resume it.

import { createReadAloud, type ClipPlayer } from '@patch/client';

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
      current = { audio, url };
      return new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error('The browser could not play the voice'));
        audio.play().catch(reject);
      });
    },
    stop: release,
  };
}

export const useReadAloud = createReadAloud(audioPlayer());
