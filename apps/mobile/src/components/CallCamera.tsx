// The phone's camera on a call (spec/07 § Video on a call): the self-preview,
// the "Camera on" chip, and the loop that takes a small JPEG every interval and
// sends it up the call. It mounts only while the camera is on, so unmounting is
// what turns the camera off. Nothing is analysed or stored.
//
// The preview floats over the conversation as a small rounded window: drag it
// and it snaps to the nearest corner, tap it and it grows or shrinks, and its
// flip button swaps front and back at once. It lives below the call bar and
// above the composer and the system navigation bar, so it covers neither.

import { usePreference } from '@patch/client';
import React from 'react';
import { PanResponder, Pressable, Text, View } from 'react-native';
import { CameraView } from 'expo-camera';
import { SwitchCamera } from 'lucide-react-native';
import {
  VIDEO_SHARPNESS,
  nearestPreviewCorner,
  previewBox,
  previewOrigin,
  type PreviewCorner,
  type PreviewSize,
} from '@patch/wire/audio';
import { useVoiceStore } from '../stores/voiceStore';
import { useUiStore } from '../stores/uiStore';
import { callVideoSupport, flipCallCamera, stopCallVideo } from '../lib/callVideo';
import { sendVideoFrame } from '../lib/voiceCall';
import { frameFits, pickPictureSize } from '../lib/videoFrames';
import { fixed, fonts, radii, space, textMin } from '../lib/theme';
import { errorCopy } from '@patch/wire';

/** The room kept above the system navigation bar for the composer, which every chat screen ends in. */
export const COMPOSER_CLEARANCE = 96;
/** The preview's height when only its chip fits. */
const FOLDED_HEIGHT = 28;
/** A touch that moves less than this is a tap, not a drag. */
const TAP_SLOP = 8;

/** Mounted only while the camera is on and the call is live: unmounting is what turns the camera off. */
export function CallCamera({
  clearance = COMPOSER_CLEARANCE,
}: {
  /** The room kept at the foot for what the screen draws there: the composer, or Patch Voice's call panel. */
  clearance?: number;
}): React.ReactElement | null {
  const on = useVoiceStore((s) => s.callVideo) !== null;
  const paused = useVoiceStore((s) => s.callPaused) !== null;
  const failed = useVoiceStore((s) => s.callError) !== null;
  return on && !paused && !failed ? <CameraPreview clearance={clearance} /> : null;
}

function CameraPreview({ clearance }: { clearance: number }): React.ReactElement | null {
  const video = useVoiceStore((s) => s.callVideo);
  const sharpness = usePreference((p) => p.videoSharpness ?? 'low');
  const [window, setWindow] = React.useState<{ width: number; height: number } | null>(null);
  // The room kept at the foot changes with no layout of its own here (a card comes up on the call screen).
  const area =
    window === null ? null : { ...window, height: Math.max(0, window.height - clearance) };
  const [corner, setCorner] = React.useState<PreviewCorner>('top-right');
  const [size, setSize] = React.useState<PreviewSize>('small');
  const [drag, setDrag] = React.useState<{ dx: number; dy: number } | null>(null);

  const camera = React.useRef<CameraView>(null);
  // The size is the one the camera of this facing reported; the other camera is asked again.
  const [sized, setSized] = React.useState<{ facing: string; size: string } | null>(null);
  const spec = VIDEO_SHARPNESS[sharpness];
  const facing = video?.facing;
  const pictureSize = sized !== null && sized.facing === facing ? sized.size : undefined;

  // The camera is ready to take a picture only once it has opened with the size
  // chosen for it: naming that size rebinds the camera, and a picture asked for
  // mid-rebind is aborted. The first open finds the sizes and names the nearest
  // the sharpness; the open after the rebind is the one that starts the pictures.
  const [ready, setReady] = React.useState<string | null>(null);
  const onReady = (): void => {
    if (pictureSize !== undefined) {
      setReady(`${facing}:${pictureSize}`);
      return;
    }
    camera.current
      ?.getAvailablePictureSizesAsync()
      .then((sizes) => {
        const picked = pickPictureSize(sizes, spec.maxSide);
        if (facing !== undefined && picked !== undefined) setSized({ facing, size: picked });
      })
      .catch((e: unknown) => {
        useUiStore.getState().pushError(errorCopy.title('cameraFailed'), { detail: String(e) });
        stopCallVideo();
      });
  };

  React.useEffect(() => {
    if (facing === undefined || pictureSize === undefined || ready !== `${facing}:${pictureSize}`)
      return;
    const support = callVideoSupport();
    if (!support.supported) return;
    let stopped = false;
    void (async () => {
      while (!stopped) {
        const startedAt = Date.now();
        try {
          const pic = await camera.current?.takePictureAsync({
            quality: spec.quality,
            base64: true,
            shutterSound: false,
          });
          if (stopped) return;
          const data = pic?.base64;
          if (data === undefined || data === '') throw new Error('the camera returned no picture');
          if (!frameFits(data)) throw new Error('a camera frame is too large to send');
          sendVideoFrame({
            type: 'audio.video_frame',
            source: 'camera',
            mimeType: 'image/jpeg',
            data,
          });
        } catch (e) {
          if (stopped) return;
          useUiStore.getState().pushError(errorCopy.title('cameraFailed'), { detail: e as Error });
          stopCallVideo();
          return;
        }
        await new Promise((r) =>
          setTimeout(r, Math.max(0, support.frameIntervalMs - (Date.now() - startedAt))),
        );
      }
    })();
    return () => {
      stopped = true;
    };
  }, [facing, pictureSize, ready, spec.quality]);

  // One responder for the preview's life: a new one per render (the drag itself
  // re-renders) would hand the release to an instance that never saw the move,
  // reading every drag as a tap. It reads the latest layout through a ref.
  const layoutNow = React.useRef<{
    area: { width: number; height: number } | null;
    box: ReturnType<typeof previewBox> | null;
    origin: { x: number; y: number } | null;
  }>({ area: null, box: null, origin: null });
  const pan = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderMove: (_e, g) => setDrag({ dx: g.dx, dy: g.dy }),
        onPanResponderRelease: (_e, g) => {
          setDrag(null);
          const { area, box, origin } = layoutNow.current;
          if (area === null || box === null || origin === null) return;
          if (Math.abs(g.dx) < TAP_SLOP && Math.abs(g.dy) < TAP_SLOP) {
            setSize((s) => (s === 'small' ? 'large' : 'small'));
            return;
          }
          setCorner(
            nearestPreviewCorner(
              { x: origin.x + g.dx + box.width / 2, y: origin.y + g.dy + box.height / 2 },
              area,
            ),
          );
        },
        onPanResponderTerminate: () => setDrag(null),
      }),
    [],
  );

  if (video === null) return null;

  const whole = area === null ? null : previewBox(area.width, size);
  // With no room for the picture (the keyboard is up under a card) only its chip stays, and the camera goes on.
  const folded = area !== null && whole !== null && area.height < whole.height + 2 * space.sm;
  const box = whole !== null && folded ? { width: whole.width, height: FOLDED_HEIGHT } : whole;
  const origin = area === null || box === null ? null : previewOrigin(corner, area, box, space.sm);
  layoutNow.current = { area, box, origin };
  const left = origin === null ? 0 : origin.x + (drag?.dx ?? 0);
  const top = origin === null ? 0 : origin.y + (drag?.dy ?? 0);

  return (
    <View
      testID="call-camera-area"
      pointerEvents="box-none"
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setWindow({ width, height });
      }}
      style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
    >
      {box === null ? null : (
        <View
          testID="call-camera"
          {...pan.panHandlers}
          style={{
            position: 'absolute',
            left,
            top,
            width: box.width,
            height: box.height,
            borderRadius: radii.radius,
            overflow: 'hidden',
            backgroundColor: fixed.stripGround,
          }}
        >
          {/* One view for the call's life, never keyed on facing: a dropped view
              unbinds the shared camera provider, and on a remount that runs after
              the new view has bound the other lens, leaving the preview black. */}
          <CameraView
            ref={camera}
            style={{ flex: 1 }}
            facing={video.facing}
            animateShutter={false}
            {...(pictureSize !== undefined ? { pictureSize } : {})}
            onCameraReady={onReady}
          />
          <View
            style={{
              position: 'absolute',
              top: space.xs,
              left: space.xs,
              paddingHorizontal: space.sm,
              borderRadius: 999,
              backgroundColor: fixed.stripAccent,
            }}
          >
            <Text
              testID="call-camera-chip"
              style={{ color: fixed.stripGround, fontFamily: fonts.bodyMedium, fontSize: textMin }}
            >
              Camera on
            </Text>
          </View>
          {folded ? null : (
            <Pressable
              testID="call-camera-preview-flip"
              onPress={flipCallCamera}
              accessibilityRole="button"
              accessibilityLabel="Switch camera"
              hitSlop={6}
              style={{
                position: 'absolute',
                right: space.xs,
                bottom: space.xs,
                width: 36,
                height: 36,
                borderRadius: 18,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: fixed.stripButton,
              }}
            >
              <SwitchCamera size={18} color={fixed.stripOn} />
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
