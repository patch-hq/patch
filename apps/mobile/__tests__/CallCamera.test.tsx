// The phone's self-preview on a call (spec/07 § Video on a call): a small
// floating window that snaps to a corner, grows on a tap, flips on a button,
// and goes away with the camera, a pause or a failed call.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewBox } from '@patch/wire/audio';
import { actSync, byTestId, findHost, queryHost, renderRN, update } from './testUtils/render';
import { useVoiceStore } from '../src/stores/voiceStore';
import { __setSafeAreaInsets } from './stubs/safe-area-context';

// Counts how many camera views have been created: a flip must reuse the one view.
const cameraViews = vi.hoisted(() => ({ mounted: 0 }));
vi.mock('expo-camera', async () => {
  const R = await import('react');
  return {
    CameraView: R.forwardRef<unknown, Record<string, unknown>>((props, ref) => {
      R.useEffect(() => {
        cameraViews.mounted += 1;
      }, []);
      return R.createElement('CameraView', { ...props, ref });
    }),
  };
});

vi.mock('../src/lib/voiceCall', () => ({ sendVideoFrame: vi.fn(() => true) }));

import { CallCamera, COMPOSER_CLEARANCE } from '../src/components/CallCamera';

const WINDOW = { width: 400, height: 800 };
const mounted: ReturnType<typeof renderRN>[] = [];

function mount(): ReturnType<typeof renderRN> {
  const r = renderRN(<CallCamera />);
  mounted.push(r);
  return r;
}
function layout(r: ReturnType<typeof renderRN>): void {
  actSync(() =>
    findHost(r.root, byTestId('call-camera-area')).props['onLayout']({
      nativeEvent: { layout: { x: 0, y: 0, ...WINDOW } },
    }),
  );
}
const preview = (r: ReturnType<typeof renderRN>) => findHost(r.root, byTestId('call-camera'));
const style = (r: ReturnType<typeof renderRN>) =>
  preview(r).props['style'] as { left: number; top: number; width: number; height: number };
function drag(r: ReturnType<typeof renderRN>, dx: number, dy: number): void {
  actSync(() => preview(r).props['onPanResponderMove']({}, { dx, dy }));
  actSync(() => preview(r).props['onPanResponderRelease']({}, { dx, dy }));
}

beforeEach(() => {
  cameraViews.mounted = 0;
  __setSafeAreaInsets({ bottom: 24 });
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

describe('the floating self-preview', () => {
  it('is a small window in the top right, not a full-width section', () => {
    const r = mount();
    layout(r);
    const s = style(r);
    expect(s.width).toBe(previewBox(WINDOW.width, 'small').width);
    expect(s.width).toBeLessThan(WINDOW.width * 0.3);
    expect(s.left + s.width).toBeLessThan(WINDOW.width);
    expect(s.top).toBeLessThan(40);
  });

  it('keeps the Camera on chip', () => {
    const r = mount();
    layout(r);
    expect(queryHost(r.root, byTestId('call-camera-chip'))).not.toBeNull();
  });

  it('snaps to the nearest corner when dragged and let go', () => {
    const r = mount();
    layout(r);
    const before = style(r);
    drag(r, -300, 0);
    expect(style(r).left).toBeLessThan(before.left - 200);
    drag(r, 0, 900);
    // The bottom corners sit above the composer. The navigation bar is already
    // outside the area (the root layout pads past it), so it is not subtracted again.
    const s = style(r);
    expect(s.top + s.height).toBeLessThanOrEqual(WINDOW.height - COMPOSER_CLEARANCE);
    expect(s.top).toBeGreaterThan(300);
  });

  it('moves up when the room kept at the foot grows, with no new layout of its own', () => {
    const r = mount();
    layout(r);
    drag(r, 0, 900);
    update(r, <CallCamera clearance={400} />);
    const s = style(r);
    expect(s.top + s.height).toBeLessThanOrEqual(WINDOW.height - 400);
  });

  it('folds to its chip where the picture does not fit, and comes back', () => {
    const r = mount();
    layout(r);
    const whole = style(r).height;
    update(r, <CallCamera clearance={WINDOW.height - 60} />);
    const s = style(r);
    expect(s.top + s.height).toBeLessThanOrEqual(60);
    expect(queryHost(r.root, byTestId('call-camera-chip'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('call-camera-preview-flip'))).toBeNull();
    update(r, <CallCamera />);
    expect(style(r).height).toBe(whole);
    expect(cameraViews.mounted).toBe(1);
  });

  it('keeps one responder through a drag, so the release is the same gesture as the move', () => {
    // A responder rebuilt on each render (a drag re-renders it) loses the gesture:
    // the release reaches an instance that never saw the move and reads as a tap.
    const r = mount();
    layout(r);
    const release = preview(r).props['onPanResponderRelease'];
    actSync(() => preview(r).props['onPanResponderMove']({}, { dx: -50, dy: 0 }));
    expect(preview(r).props['onPanResponderRelease']).toBe(release);
  });

  it('grows on a tap and shrinks on the next', () => {
    const r = mount();
    layout(r);
    const small = style(r).width;
    drag(r, 0, 0);
    expect(style(r).width).toBe(previewBox(WINDOW.width, 'large').width);
    expect(style(r).width).toBeGreaterThan(small);
    drag(r, 0, 0);
    expect(style(r).width).toBe(small);
  });

  it('flips the camera from the preview, at once', () => {
    const r = mount();
    layout(r);
    actSync(() => findHost(r.root, byTestId('call-camera-preview-flip')).props['onPress']());
    expect(useVoiceStore.getState().callVideo).toEqual({ facing: 'back' });
    expect(useVoiceStore.getState().activeSession).not.toBeNull();
  });

  it('flips on the one camera view, so the old view cannot release the camera the new one just opened', () => {
    // Native, a view being dropped unbinds the shared camera provider. A flip that
    // mounts a second view (a changed key) has the first view's teardown run after
    // the second has bound the other lens: the preview goes black for good.
    const r = mount();
    layout(r);
    const before = cameraViews.mounted;
    for (let i = 0; i < 4; i++)
      actSync(() => findHost(r.root, byTestId('call-camera-preview-flip')).props['onPress']());
    expect(useVoiceStore.getState().callVideo).toEqual({ facing: 'front' });
    expect(cameraViews.mounted).toBe(before);
    expect(
      findHost(r.root, byTestId('call-camera')).findByType('CameraView' as never).props['facing'],
    ).toBe('front');
  });

  it('keeps clear of what the screen draws at the foot: the room it is told, not the composer’s', () => {
    const r = renderRN(<CallCamera clearance={200} />);
    mounted.push(r);
    layout(r);
    actSync(() => undefined);
    // Dragged to the bottom, it stops above the clearance.
    drag(r, 0, 5_000);
    const s = style(r);
    expect(s.top + s.height).toBeLessThanOrEqual(WINDOW.height - 200);
    expect(s.top + s.height).toBeLessThan(WINDOW.height - COMPOSER_CLEARANCE);
  });

  it('is gone when the camera is off, the call is paused or the call failed', () => {
    const r = mount();
    layout(r);
    actSync(() => useVoiceStore.setState({ callPaused: { at: 1 } as never }));
    expect(queryHost(r.root, byTestId('call-camera-area'))).toBeNull();
    actSync(() => useVoiceStore.setState({ callPaused: null, callError: 'x' }));
    expect(queryHost(r.root, byTestId('call-camera-area'))).toBeNull();
    actSync(() => useVoiceStore.setState({ callError: null, callVideo: null }));
    expect(queryHost(r.root, byTestId('call-camera-area'))).toBeNull();
  });
});
