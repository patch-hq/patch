// The self-preview's picture loop (spec/07 § Video on a call): the first open
// finds the sizes and names one, which rebinds the camera; pictures are asked
// for only once the camera has opened again with that size, because a picture
// requested mid-rebind is aborted by the camera ("Failed to capture image").

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actSync, byTestId, findHost, renderRN } from './testUtils/render';
import { useVoiceStore } from '../src/stores/voiceStore';

const takePicture = vi.fn(async () => ({ base64: 'AAAA' }));
let props: { onCameraReady: () => void; pictureSize?: string } | null = null;

vi.mock('expo-camera', () => {
  const CameraView = React.forwardRef<unknown, Record<string, unknown>>((p, ref) => {
    props = p as never;
    React.useImperativeHandle(ref, () => ({
      takePictureAsync: takePicture,
      getAvailablePictureSizesAsync: async () => ['1280x720', '1600x1200'],
    }));
    return null;
  });
  return { CameraView };
});
vi.mock('../src/lib/voiceCall', () => ({ sendVideoFrame: vi.fn(() => true) }));
vi.mock('../src/lib/callVideo', () => ({
  callVideoSupport: () => ({ supported: true, frameIntervalMs: 60_000 }),
  flipCallCamera: vi.fn(),
  stopCallVideo: vi.fn(),
}));

import { CallCamera } from '../src/components/CallCamera';

const mounted: ReturnType<typeof renderRN>[] = [];
beforeEach(() => {
  takePicture.mockClear();
  props = null;
  useVoiceStore.setState({
    activeSession: { sessionId: 's', chatId: 'c', audioUrl: '/a', startedAt: 0 },
    callVideo: { facing: 'front' },
    callPaused: null,
    callError: null,
  });
});
afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
});

describe('the picture loop', () => {
  it('takes no picture until the camera has opened with the chosen size', async () => {
    const r = renderRN(<CallCamera />);
    mounted.push(r);
    actSync(() =>
      findHost(r.root, byTestId('call-camera-area')).props['onLayout']({
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
      }),
    );
    // The first open: the size is not chosen yet.
    actSync(() => props?.onCameraReady());
    await vi.waitFor(() => expect(props?.pictureSize).toBe('1280x720'));
    // Naming the size rebinds the camera: nothing is asked of it until it reopens.
    expect(takePicture).not.toHaveBeenCalled();
    actSync(() => props?.onCameraReady());
    await vi.waitFor(() => expect(takePicture).toHaveBeenCalledTimes(1));
  });
});
