// The call bar's video controls (spec/07 § Video on a call): camera, share
// screen, and the self-preview with a clear "Camera on" or "Sharing" chip.
// Video is off at the start of every call. A voice agent that takes no video
// leaves the buttons in place and says why when pressed.

import type { JSX } from 'react';
import { useEffect, useRef } from 'react';
import { Monitor, Video, VideoOff } from 'lucide-react';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { callVideoSupport, startCallVideo, stopCallVideo } from '../lib/callVideo.js';

/** Whether this browser or app can share a screen. */
function canShareScreen(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  );
}

export function CallVideoButtons(): JSX.Element | null {
  const video = useVoiceStore((s) => s.call?.video ?? null);
  const paused = useVoiceStore((s) => s.call?.paused ?? null);
  const call = useVoiceStore((s) => s.call);
  if (!call || paused !== null) return null;
  const support = callVideoSupport();
  const fail = (e: unknown): void => useUiStore.getState().pushError((e as Error).message);
  const press = (source: 'camera' | 'screen'): void => {
    if (!support.supported) {
      useUiStore.getState().pushError(support.reason);
      return;
    }
    if (video?.source === source) stopCallVideo();
    else void startCallVideo(source).catch(fail);
  };
  return (
    <>
      <button
        type="button"
        className={`vb-action ${video?.source === 'camera' ? 'live' : ''}`}
        data-testid="voice-bar-camera"
        aria-label={video?.source === 'camera' ? 'turn camera off' : 'turn camera on'}
        aria-pressed={video?.source === 'camera'}
        aria-disabled={!support.supported}
        title={support.supported ? 'Camera' : support.reason}
        onClick={() => press('camera')}
      >
        {video?.source === 'camera' ? (
          <Video size={16} aria-hidden />
        ) : (
          <VideoOff size={16} aria-hidden />
        )}
      </button>
      {canShareScreen() ? (
        <button
          type="button"
          className={`vb-action ${video?.source === 'screen' ? 'live' : ''}`}
          data-testid="voice-bar-share"
          aria-label={video?.source === 'screen' ? 'stop sharing' : 'share screen'}
          aria-pressed={video?.source === 'screen'}
          aria-disabled={!support.supported}
          title={support.supported ? 'Share screen' : support.reason}
          onClick={() => press('screen')}
        >
          <Monitor size={16} aria-hidden />
        </button>
      ) : null}
    </>
  );
}

/** The self-preview and the chip that says what is being sent. Nothing when video is off. */
export function CallVideoPreview(): JSX.Element | null {
  const video = useVoiceStore((s) => s.call?.video ?? null);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && video) el.srcObject = video.stream;
  }, [video]);
  if (!video) return null;
  const label = video.source === 'camera' ? 'Camera on' : 'Sharing';
  return (
    <div className="vb-video" data-testid="voice-bar-video" data-source={video.source}>
      <video
        ref={ref}
        className="vb-video-preview"
        data-testid="voice-bar-preview"
        autoPlay
        muted
        playsInline
      />
      <span className="vb-video-chip" data-testid="voice-bar-video-chip">
        {label}
      </span>
    </div>
  );
}
