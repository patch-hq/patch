// The phone's camera on a call (spec/07 § Video on a call): the self-preview,
// the "Camera on" chip, and the loop that takes a small JPEG every interval and
// sends it up the call. It mounts only while the camera is on, so unmounting is
// what turns the camera off. Nothing is analysed or stored.

import React from 'react';
import { Text, View } from 'react-native';
import { CameraView } from 'expo-camera';
import { VIDEO_SHARPNESS } from '@patch/wire/audio';
import { useVoiceStore } from '../stores/voiceStore';
import { useUiStore } from '../stores/uiStore';
import { useSettingsStore } from '../stores/settingsStore';
import { callVideoSupport, stopCallVideo } from '../lib/callVideo';
import { sendVideoFrame } from '../lib/voiceCall';
import { frameFits, pickPictureSize } from '../lib/videoFrames';
import { fixed, fonts, radii, space, textMin } from '../lib/theme';

export function CallCamera(): React.ReactElement | null {
  const video = useVoiceStore((s) => s.callVideo);
  const sharpness = useSettingsStore((s) => s.data?.preferences.videoSharpness ?? 'low');
  const camera = React.useRef<CameraView>(null);
  const [pictureSize, setPictureSize] = React.useState<string | undefined>(undefined);
  const spec = VIDEO_SHARPNESS[sharpness];
  const facing = video?.facing;

  // The size the camera takes pictures at, nearest the sharpness; a change of
  // sharpness or camera asks again.
  const onReady = (): void => {
    camera.current
      ?.getAvailablePictureSizesAsync()
      .then((sizes) => setPictureSize(pickPictureSize(sizes, spec.maxSide)))
      .catch((e: unknown) => {
        useUiStore.getState().pushError(`Camera: ${String(e)}`);
        stopCallVideo();
      });
  };

  React.useEffect(() => {
    if (facing === undefined || pictureSize === undefined) return;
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
          useUiStore.getState().pushError(`Camera: ${(e as Error).message}`);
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
  }, [facing, pictureSize, spec.quality]);

  if (video === null) return null;
  return (
    <View
      testID="call-camera"
      style={{ width: 120, height: 160, borderRadius: radii.md, overflow: 'hidden' }}
    >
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
    </View>
  );
}
