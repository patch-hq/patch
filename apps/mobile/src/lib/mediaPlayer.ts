import { createVideoPlayer, type VideoPlayer, type VideoSource } from 'expo-video';

export interface MediaPlayerEvents {
  ended: () => void;
  failed: (e: Error) => void;
}

/**
 * Sound that is a media session: Android shows a media notification, the lock screen and headphone
 * buttons control it, and it carries on with the app in the background.
 */
export function openMediaPlayer(source: VideoSource, on: MediaPlayerEvents): VideoPlayer {
  const p = createVideoPlayer(source);
  p.showNowPlayingNotification = true;
  p.staysActiveInBackground = true;
  p.audioMixingMode = 'doNotMix';
  p.addListener('playToEnd', () => on.ended());
  p.addListener('statusChange', ({ status, error }) => {
    if (status === 'error') on.failed(new Error(error?.message ?? 'the sound would not play'));
  });
  return p;
}
