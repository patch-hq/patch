// The phone's way of playing a read-aloud clip: an expo-video media session, so Android shows a
// media notification and the lock screen and headphone buttons control it.

import { createVideoPlayer, type VideoPlayer } from 'expo-video';
import * as FileSystem from 'expo-file-system/legacy';
import { createReadAloud, type ClipPlayer } from '@patch/client';
import { TTS_CLIP_MAX_CHARS } from '@patch/wire';
import { bytesToBase64 } from './base64';
import { useReadRate } from './readRate';

interface Session {
  uri: string;
  player: VideoPlayer | null;
}

export function createPhonePlayer(): ClipPlayer {
  let active: Session | null = null;
  let clips = 0;

  const release = (session: Session): void => {
    session.player?.release();
    void FileSystem.deleteAsync(session.uri, { idempotent: true });
  };

  useReadRate.subscribe(({ rate }) => {
    if (active?.player) active.player.playbackRate = rate;
  });

  return {
    play(wav) {
      const session: Session = {
        uri: `${FileSystem.cacheDirectory ?? ''}read-aloud-${++clips}.wav`,
        player: null,
      };
      active = session;
      const done = (): void => {
        if (active === session) active = null;
        release(session);
      };
      return new Promise<void>((resolve, reject) => {
        FileSystem.writeAsStringAsync(session.uri, bytesToBase64(new Uint8Array(wav)), {
          encoding: FileSystem.EncodingType.Base64,
        })
          .then(() => {
            if (active !== session) return release(session);
            const p = createVideoPlayer({ uri: session.uri });
            session.player = p;
            p.showNowPlayingNotification = true;
            p.staysActiveInBackground = true;
            p.audioMixingMode = 'doNotMix';
            p.playbackRate = useReadRate.getState().rate;
            p.preservesPitch = true;
            p.addListener('playToEnd', () => {
              done();
              resolve();
            });
            p.addListener('statusChange', ({ status, error }) => {
              if (status !== 'error') return;
              done();
              reject(new Error(error?.message ?? 'the clip would not play'));
            });
            p.play();
          })
          .catch((e: unknown) => {
            done();
            reject(e instanceof Error ? e : new Error(String(e)));
          });
      });
    },
    stop() {
      if (active === null) return;
      const session = active;
      active = null;
      release(session);
    },
  };
}

export const useReadAloud = createReadAloud(createPhonePlayer(), TTS_CLIP_MAX_CHARS);
