// The call bar's video controls (spec/07 § Video on a call): camera, switch
// camera, share screen, and the self-preview with a clear "Camera on" or
// "Sharing" chip. The preview floats over the page as a small window: drag it
// and it snaps to the nearest corner, click it and it grows or shrinks.
// Video is off at the start of every call. A voice agent that takes no video
// leaves the buttons in place and says why when pressed.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Monitor, SwitchCamera, Video, VideoOff } from 'lucide-react';
import {
  nearestPreviewCorner,
  previewBox,
  previewOrigin,
  type PreviewCorner,
  type PreviewSize,
} from '@patch/wire/audio';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import {
  callVideoSupport,
  flipCallCamera,
  startCallVideo,
  stopCallVideo,
} from '../lib/callVideo.js';
import { errorCopy } from '@patch/wire';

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
  const fail = (e: unknown): void =>
    useUiStore
      .getState()
      .pushError(errorCopy.title('videoFailed'), { detail: (e as Error).message });
  const press = (source: 'camera' | 'screen'): void => {
    if (!support.supported) {
      useUiStore
        .getState()
        .pushError(errorCopy.title('videoUnavailable'), { detail: support.reason });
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
          <Video size={18} aria-hidden />
        ) : (
          <VideoOff size={18} aria-hidden />
        )}
      </button>
      {video?.source === 'camera' ? (
        <button
          type="button"
          className="vb-action"
          data-testid="voice-bar-flip"
          aria-label="switch camera"
          title="Switch camera"
          onClick={() => void flipCallCamera().catch(fail)}
        >
          <SwitchCamera size={18} aria-hidden />
        </button>
      ) : null}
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
          <Monitor size={18} aria-hidden />
        </button>
      ) : null}
    </>
  );
}

/** The room kept at the bottom of the window for the composer. */
const COMPOSER_CLEARANCE = 112;
/** Gap to the window's edge. */
const MARGIN = 8;
/** A press that moves less than this is a click, not a drag. */
const CLICK_SLOP = 6;

/** The self-preview and the chip that says what is being sent. Nothing when video is off. */
export function CallVideoPreview(): JSX.Element | null {
  const video = useVoiceStore((s) => s.call?.video ?? null);
  const ref = useRef<HTMLVideoElement>(null);
  const press = useRef<{ x: number; y: number; id: number } | null>(null);
  const [corner, setCorner] = useState<PreviewCorner>('bottom-right');
  const [size, setSize] = useState<PreviewSize>('small');
  const [drag, setDrag] = useState<{ dx: number; dy: number } | null>(null);
  const [win, setWin] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const el = ref.current;
    if (el && video) el.srcObject = video.stream;
  }, [video]);
  useEffect(() => {
    const onResize = (): void => setWin({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  if (!video) return null;
  const label = video.source === 'camera' ? 'Camera on' : 'Sharing';
  const area = { width: win.width, height: Math.max(0, win.height - COMPOSER_CLEARANCE) };
  const box = previewBox(win.width, size);
  const origin = previewOrigin(corner, area, box, MARGIN);
  const fail = (e: unknown): void =>
    useUiStore
      .getState()
      .pushError(errorCopy.title('videoFailed'), { detail: (e as Error).message });
  return createPortal(
    <div
      className="vb-video"
      data-testid="voice-bar-video"
      data-source={video.source}
      data-corner={corner}
      data-size={size}
      style={{
        left: origin.x + (drag?.dx ?? 0),
        top: origin.y + (drag?.dy ?? 0),
        width: box.width,
        height: box.height,
      }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        press.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
      }}
      onPointerMove={(e) => {
        if (!press.current) return;
        setDrag({ dx: e.clientX - press.current.x, dy: e.clientY - press.current.y });
      }}
      onPointerUp={(e) => {
        const start = press.current;
        press.current = null;
        setDrag(null);
        if (!start) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (Math.abs(dx) < CLICK_SLOP && Math.abs(dy) < CLICK_SLOP) {
          setSize((s) => (s === 'small' ? 'large' : 'small'));
          return;
        }
        setCorner(
          nearestPreviewCorner(
            { x: origin.x + dx + box.width / 2, y: origin.y + dy + box.height / 2 },
            area,
          ),
        );
      }}
      onPointerCancel={() => {
        press.current = null;
        setDrag(null);
      }}
    >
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
      {video.source === 'camera' ? (
        <button
          type="button"
          className="vb-video-flip"
          data-testid="voice-bar-preview-flip"
          aria-label="switch camera"
          title="Switch camera"
          onClick={() => void flipCallCamera().catch(fail)}
        >
          <SwitchCamera size={16} aria-hidden />
        </button>
      ) : null}
    </div>,
    document.body,
  );
}
