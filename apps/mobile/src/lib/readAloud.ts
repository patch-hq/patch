// The phone's way of playing a read-aloud clip.

import type { VideoPlayer } from 'expo-video';
import * as FileSystem from 'expo-file-system/legacy';
import { createReadAloud, type ClipPlayer } from '@patch/client';
import { bytesToBase64 } from './base64';
import { openMediaPlayer } from './mediaPlayer';
import { useReadRate } from './readRate';

/** One message being read: one player for all its clips, so the media session lasts from first to last. */
interface Session {
  player: VideoPlayer | null;
  /** The clip's file. */
  uri: string | null;
  ended: () => void;
  failed: (e: Error) => void;
}

function openPlayer(session: Session, uri: string): VideoPlayer {
  const p = openMediaPlayer(
    { uri },
    { ended: () => session.ended(), failed: (e) => session.failed(e) },
  );
  p.playbackRate = useReadRate.getState().rate;
  p.preservesPitch = true;
  return p;
}

export function createPhonePlayer(): ClipPlayer {
  let active: Session | null = null;
  let clips = 0;

  const remove = (uri: string | null): void => {
    if (uri !== null) void FileSystem.deleteAsync(uri, { idempotent: true });
  };

  useReadRate.subscribe(({ rate }) => {
    if (active?.player) active.player.playbackRate = rate;
  });

  return {
    async play(wav) {
      const session = (active ??= {
        player: null,
        uri: null,
        ended: () => undefined,
        failed: () => undefined,
      });
      const uri = `${FileSystem.cacheDirectory ?? ''}read-aloud-${++clips}.wav`;
      remove(session.uri);
      session.uri = uri;
      await FileSystem.writeAsStringAsync(uri, bytesToBase64(new Uint8Array(wav)), {
        encoding: FileSystem.EncodingType.Base64,
      });
      if (active !== session) return remove(uri);
      const over = new Promise<void>((resolve, reject) => {
        session.ended = resolve;
        session.failed = reject;
      });
      if (session.player === null) session.player = openPlayer(session, uri);
      else await session.player.replaceAsync({ uri });
      if (active === session) session.player.play();
      return over;
    },
    stop() {
      if (active === null) return;
      const { player, uri } = active;
      active = null;
      player?.release();
      remove(uri);
    },
  };
}

export const useReadAloud = createReadAloud(createPhonePlayer());
