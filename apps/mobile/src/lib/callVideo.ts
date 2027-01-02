// Video on the open call, on the phone (spec/07 § Video on a call): the camera,
// front or back, off at the start of every call and turned on from the call
// strip. The strip's CallCamera component captures the frames; this module is
// what turns it on and off. A call is a straight conduit: nothing is analysed or kept.

import { AppState } from 'react-native';
import { videoSupport, type VideoSupport } from '@patch/wire/audio';
import { useVoiceStore } from '../stores/voiceStore';
import { useUiStore } from '../stores/uiStore';
import { ensurePermission } from './permissionGate';
import { voiceAgentOrNull } from './preferences';
import { sendVideoFrame, startVoiceCall } from './voiceCall';
import { errorCopy } from '@patch/wire';

const DIRECT_CALL_NO_VIDEO = 'A direct call has no voice agent to see.';

/** Whether the open call can carry video, and if not, why: the one answer the strip shows. */
export function callVideoSupport(): VideoSupport {
  if (useVoiceStore.getState().callDirect !== null) {
    return { supported: false, reason: DIRECT_CALL_NO_VIDEO };
  }
  const agent = voiceAgentOrNull();
  if (agent === null) {
    return { supported: false, reason: 'Settings have not loaded yet.' };
  }
  return videoSupport(agent);
}

/** Turn the camera on. Says why when it cannot, and leaves video off. */
export async function startCallCamera(facing: 'front' | 'back' = 'front'): Promise<void> {
  const st = useVoiceStore.getState();
  if (st.activeSession === null) return;
  const support = callVideoSupport();
  if (!support.supported) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('videoUnavailable'), { detail: support.reason });
    return;
  }
  if (!(await ensurePermission('camera'))) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('cameraOff'), { detail: 'Camera permission wasn’t given' });
    return;
  }
  // The call may have ended while the permission was being asked.
  if (useVoiceStore.getState().activeSession === null) return;
  useVoiceStore.getState().setCallVideo({ facing });
  sendVideoFrame({ type: 'audio.video_state', on: true });
}

/** The camera button: turns video on or off, or says why it cannot. The call strip and Patch Voice's call panel share it. */
export function toggleCallCamera(): void {
  const support = callVideoSupport();
  if (!support.supported) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('videoUnavailable'), { detail: support.reason });
  } else if (useVoiceStore.getState().callVideo !== null) stopCallVideo();
  else void startCallCamera();
}

/** Turn the camera off. Safe when it is not on. */
export function stopCallVideo(): void {
  if (useVoiceStore.getState().callVideo === null) return;
  useVoiceStore.getState().setCallVideo(null);
  sendVideoFrame({ type: 'audio.video_state', on: false });
}

/** Switch between the front and back camera. */
export function flipCallCamera(): void {
  const video = useVoiceStore.getState().callVideo;
  if (video === null) return;
  useVoiceStore.getState().setCallVideo({ facing: video.facing === 'front' ? 'back' : 'front' });
}

/** The app went to the background: the camera stops (the call itself goes on). */
AppState.addEventListener('change', (state) => {
  if (state !== 'active') stopCallVideo();
});

/**
 * A video call: a voice agent call that opens with the camera on. Refused
 * before it dials, with why, on a voice agent that takes no video.
 */
export function startVideoCall(chatId: string): void {
  const agent = voiceAgentOrNull();
  if (agent === null) {
    useUiStore.getState().pushError(errorCopy.title('settingsNotLoadedYet'));
    return;
  }
  const support = videoSupport(agent);
  if (!support.supported) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('videoUnavailable'), { detail: support.reason });
    return;
  }
  // The camera follows once the line is live: until then the call has no session to send on.
  startVoiceCall(chatId, 'call', { onLive: () => void startCallCamera() });
}
