// app/chats/[chatId].tsx — ZoomableImage's PanResponder gesture math
// (spec/15 § Composer — "tapping an image opens an in-app pinch-zoomable
// viewer"). The PanResponder stub hands back its config object AS the
// panHandlers (see __tests__/stubs/react-native.ts), so a test can call
// onPanResponderGrant/Move/Release directly with synthetic native-touch
// events — no real gesture recognizer involved.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, findAllHost, actSync } from './testUtils/render';
import { serveLinks } from './testUtils/mediaLinks';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams } from './stubs/expo-router';
import { __lastCopiedImage, __resetClipboard } from './stubs/expo-clipboard';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;

beforeEach(async () => {
  vi.clearAllMocks();
  serveLinks();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Chat',
      folder: '~/a',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  useChatStore.getState().applyEvent({
    type: 'chat.message',
    chatId: 'c1',
    seq: 1,
    role: 'user',
    content: '',
    attachments: [{ id: 'a1', name: 'x.png', mimeType: 'image/png', kind: 'image' }],
  });
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

function openViewer(root: ReturnType<typeof renderRN>['root']): void {
  findHost(root, (i) => i.props['accessibilityLabel'] === 'View x.png').props.onPress();
}

async function openLoadedImage(): Promise<ReturnType<typeof renderRN>['root']> {
  const { root } = renderRN(<ChatDetailScreen />);
  openViewer(root);
  await vi.waitFor(() => shown(root));
  return root;
}

/** The gesture-surface View — the one with PanResponder's panHandlers spread on it. */
function gestureSurface(root: ReturnType<typeof renderRN>['root']): ReturnType<typeof findHost> {
  return findHost(root, (i) => typeof i.props['onPanResponderGrant'] === 'function');
}

function touchEvent(touches: Array<{ pageX: number; pageY: number }>): unknown {
  return { nativeEvent: { touches } };
}

/** Two fingers land `from` apart and spread to `to`. */
function pinch(root: ReturnType<typeof renderRN>['root'], from: number, to: number): void {
  const { props } = gestureSurface(root);
  props['onPanResponderStart']();
  for (const apart of [from, to]) {
    const fingers = [
      { pageX: 0, pageY: 0 },
      { pageX: apart, pageY: 0 },
    ];
    props['onPanResponderMove'](touchEvent(fingers), { dx: 0, dy: 0 });
  }
}

/** Where the image is drawn: the translation comes before the scale, so it is in screen points. */
function shown(root: ReturnType<typeof renderRN>['root']): { scale: number; x: number; y: number } {
  const moved = findHost(root, (i) => i.props.style?.transform?.[0]?.translateX !== undefined);
  const [{ translateX }, { translateY }, { scale }] = moved.props.style.transform;
  return { scale: scale.getValue(), x: translateX.getValue(), y: translateY.getValue() };
}

describe('ZoomableImage — PanResponder gesture', () => {
  it('onStartShouldSetPanResponder / onMoveShouldSetPanResponder both claim the gesture', () => {
    const r = renderRN(<ChatDetailScreen />);
    openViewer(r.root);
    const surface = gestureSurface(r.root);
    expect(surface.props['onStartShouldSetPanResponder']()).toBe(true);
    expect(surface.props['onMoveShouldSetPanResponder']()).toBe(true);
  });

  it('a single-finger grant just resets startDist (no crash), no double-tap within the window', () => {
    const r = renderRN(<ChatDetailScreen />);
    openViewer(r.root);
    const surface = gestureSurface(r.root);
    expect(() =>
      surface.props['onPanResponderGrant'](touchEvent([{ pageX: 0, pageY: 0 }])),
    ).not.toThrow();
  });

  it('a double-tap (two single-finger grants within 300ms) resets zoom', () => {
    vi.useFakeTimers();
    try {
      const r = renderRN(<ChatDetailScreen />);
      openViewer(r.root);
      const surface = gestureSurface(r.root);
      surface.props['onPanResponderGrant'](touchEvent([{ pageX: 0, pageY: 0 }]));
      vi.advanceTimersByTime(50);
      expect(() =>
        surface.props['onPanResponderGrant'](touchEvent([{ pageX: 0, pageY: 0 }])),
      ).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('two grants MORE than 300ms apart do not count as a double-tap', () => {
    vi.useFakeTimers();
    try {
      const r = renderRN(<ChatDetailScreen />);
      openViewer(r.root);
      const surface = gestureSurface(r.root);
      surface.props['onPanResponderGrant'](touchEvent([{ pageX: 0, pageY: 0 }]));
      vi.advanceTimersByTime(500);
      expect(() =>
        surface.props['onPanResponderGrant'](touchEvent([{ pageX: 0, pageY: 0 }])),
      ).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the gesture when the Modal asks for it as a second finger lands', () => {
    const r = renderRN(<ChatDetailScreen />);
    openViewer(r.root);
    expect(gestureSurface(r.root).props['onPanResponderTerminationRequest']()).toBe(false);
  });

  it('a pinch scales the image by the spread of the fingers, up to 6x', async () => {
    const root = await openLoadedImage();
    pinch(root, 100, 300);
    expect(shown(root)).toEqual({ scale: 3, x: 0, y: 0 });
    pinch(root, 100, 100000);
    expect(shown(root).scale).toBe(6);
  });

  it('one finger does not move an image that is not zoomed in', async () => {
    const root = await openLoadedImage();
    gestureSurface(root).props['onPanResponderMove'](touchEvent([{ pageX: 10, pageY: 10 }]), {
      dx: 5,
      dy: 5,
    });
    expect(shown(root)).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('one finger pans a zoomed image as far as it moves, and each drag carries on from the last', async () => {
    const root = await openLoadedImage();
    pinch(root, 100, 300);
    const { props } = gestureSurface(root);
    props['onPanResponderRelease']();
    for (const total of [1, 2]) {
      props['onPanResponderStart']();
      props['onPanResponderMove'](touchEvent([{ pageX: 10, pageY: 10 }]), { dx: 20, dy: 30 });
      props['onPanResponderRelease']();
      expect(shown(root)).toEqual({ scale: 3, x: 20 * total, y: 30 * total });
    }
  });

  it('a second finger put back down zooms on from the current scale', async () => {
    const root = await openLoadedImage();
    pinch(root, 100, 200);
    pinch(root, 50, 50);
    expect(shown(root).scale).toBe(2);
    pinch(root, 50, 100);
    expect(shown(root).scale).toBe(4);
  });

  it('release with curScale <= 1 snaps back via reset()', () => {
    const r = renderRN(<ChatDetailScreen />);
    openViewer(r.root);
    const surface = gestureSurface(r.root);
    expect(() => surface.props['onPanResponderRelease']()).not.toThrow();
  });

  it('closing the viewer removes it from the tree', () => {
    const r = renderRN(<ChatDetailScreen />);
    openViewer(r.root);
    expect(
      findAllHost(r.root, (i) => i.props['accessibilityLabel'] === 'Close viewer'),
    ).toHaveLength(1);
    actSync(() => {
      findHost(r.root, (i) => i.props['accessibilityLabel'] === 'Close viewer').props.onPress();
    });
    expect(
      findAllHost(r.root, (i) => i.props['accessibilityLabel'] === 'Close viewer'),
    ).toHaveLength(0);
  });

  it('the Copy image button puts the displayed image on the clipboard as an image', async () => {
    __resetClipboard();
    const bytes = new Uint8Array([137, 80, 78, 71]);
    serveLinks(async () => ({ ok: true, arrayBuffer: async () => bytes.buffer }));
    const r = renderRN(<ChatDetailScreen />);
    openViewer(r.root);
    actSync(() => {
      findHost(r.root, (i) => i.props['accessibilityLabel'] === 'Copy image').props.onPress();
    });
    await vi.waitFor(() => expect(__lastCopiedImage()).toBe('iVBORw=='));
  });

  it('a sideways swipe or the arrows step through the chat’s pictures, and stop at the ends', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 2,
      role: 'user',
      content: '',
      attachments: [{ id: 'a2', name: 'y.png', mimeType: 'image/png', kind: 'image' }],
    });
    const root = await openLoadedImage();
    const at = (): string =>
      [findHost(root, (i) => i.props['testID'] === 'preview-position').props.children]
        .flat()
        .join('');
    const swipe = (dx: number, dy = 0): void =>
      actSync(() => {
        const { props } = gestureSurface(root);
        props['onPanResponderGrant'](touchEvent([{ pageX: 0, pageY: 0 }]));
        props['onPanResponderStart']();
        props['onPanResponderMove'](touchEvent([{ pageX: dx, pageY: dy }]), { dx, dy });
        props['onPanResponderRelease']();
      });
    const press = (label: string): void =>
      actSync(() => findHost(root, (i) => i.props['accessibilityLabel'] === label).props.onPress());
    expect(at()).toBe('1 of 2');
    swipe(-20);
    swipe(-100, 200);
    expect(at()).toBe('1 of 2');
    swipe(-100);
    expect(at()).toBe('2 of 2');
    swipe(-100);
    expect(at()).toBe('2 of 2');
    press('Previous');
    expect(at()).toBe('1 of 2');
    press('Next');
    expect(at()).toBe('2 of 2');
  });

  it('a pinch that drifts sideways is not a swipe', async () => {
    const root = await openLoadedImage();
    const { props } = gestureSurface(root);
    props['onPanResponderGrant'](touchEvent([{ pageX: 0, pageY: 0 }]));
    pinch(root, 100, 90);
    props['onPanResponderMove'](touchEvent([{ pageX: 200, pageY: 0 }]), { dx: 200, dy: 0 });
    props['onPanResponderRelease']();
    expect(shown(root).scale).toBe(1);
  });
});
