// Video on the open call (spec/07 § Video on a call): the camera or a screen
// share, off at the start of every call, turned on from the call bar. The call
// is a straight conduit: this module captures and downscales frames
// (videoCapture.ts) and sends them up the call's audio socket; nothing is kept.

import { videoSupport, type VideoSource, type VideoSupport } from '@patch/wire/audio';
import { useVoiceStore } from '../stores/voiceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import {
  openVideoStream,
  startFrameLoop,
  stopStream,
  type CameraFacing,
  type VideoMedia,
} from './videoCapture.js';

let stopLoop: (() => void) | null = null;

/** Why a direct call cannot carry video: it has no voice agent to look. */
const DIRECT_CALL_NO_VIDEO = 'A direct call has no voice agent to see.';

/** Whether the open call can carry video, and if not, why: the one answer the bar shows. */
export function callVideoSupport(): VideoSupport {
  const call = useVoiceStore.getState().call;
  if (call?.direct) return { supported: false, reason: DIRECT_CALL_NO_VIDEO };
  return videoSupport(usePreferencesStore.getState().preferences.voiceAgent);
}

function sendFrame(data: string, source: VideoSource): void {
  const session = useVoiceStore.getState().session;
  if (!session) return;
  session.send({
    type: 'audio.video_frame',
    sessionId: session.sessionId,
    source,
    mimeType: 'image/jpeg',
    data,
  });
}

function sendState(on: boolean): void {
  const session = useVoiceStore.getState().session;
  session?.send({ type: 'audio.video_state', sessionId: session.sessionId, on });
}

/**
 * Turn the camera or a share on. Replaces what was on. Rejects with the
 * reason when the call cannot carry video or the device refuses.
 */
export async function startCallVideo(
  source: VideoSource,
  facing: CameraFacing = 'user',
  media?: VideoMedia,
): Promise<void> {
  const support = callVideoSupport();
  if (!support.supported) throw new Error(support.reason);
  if (!useVoiceStore.getState().call) throw new Error('There is no call to send video on.');
  const stream = await openVideoStream(source, facing, media);
  // The call may have ended while the permission prompt was open.
  if (!useVoiceStore.getState().call) {
    stopStream(stream);
    return;
  }
  stopCallVideo();
  stopLoop = startFrameLoop({
    stream,
    sharpness: () => usePreferencesStore.getState().preferences.videoSharpness,
    intervalMs: support.frameIntervalMs,
    onFrame: (data) => sendFrame(data, source),
    onEnded: () => stopCallVideo(),
  });
  useVoiceStore.getState().setCallVideo({ source, facing, stream });
  sendState(true);
}

/** Turn the video off: the camera light goes out and the share ends. Safe when nothing is on. */
export function stopCallVideo(): void {
  const video = useVoiceStore.getState().call?.video ?? null;
  stopLoop?.();
  stopLoop = null;
  if (video === null) return;
  stopStream(video.stream);
  sendState(false);
  useVoiceStore.getState().setCallVideo(null);
}

/** Switch between the front and back camera. */
export async function flipCallCamera(media?: VideoMedia): Promise<void> {
  const video = useVoiceStore.getState().call?.video;
  if (!video || video.source !== 'camera') return;
  await startCallVideo('camera', video.facing === 'user' ? 'environment' : 'user', media);
}

/**
 * The page went to the background: the camera stops. A screen share is made to
 * be used from other windows, so it goes on, with its indicator still up.
 */
export function stopCameraWhenHidden(): void {
  if (useVoiceStore.getState().call?.video?.source === 'camera') stopCallVideo();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCameraWhenHidden();
  });
}
