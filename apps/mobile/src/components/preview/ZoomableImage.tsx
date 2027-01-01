import React from 'react';
import { Animated, PanResponder, View } from 'react-native';
import { ServedImage } from '../chat/timeline/ServedImage';

/** How far one finger travels, in points, for a drag across a fitted picture to be a swipe. */
const SWIPE = 60;

// spec/15 § Composer — one PanResponder drives pinch (scale) and drag (pan) on the image, and a
// sideways swipe while it is fitted; a double-tap resets. No native gesture dependency.
export function ZoomableImage({
  url,
  name,
  onSwipe,
}: {
  url: string;
  name: string;
  /** `1` for a swipe to the left, which asks for the next picture. */
  onSwipe: (delta: -1 | 1) => void;
}): React.ReactElement {
  const onSwipeRef = React.useRef(onSwipe);
  onSwipeRef.current = onSwipe;
  const scale = React.useRef(new Animated.Value(1)).current;
  const translateX = React.useRef(new Animated.Value(0)).current;
  const translateY = React.useRef(new Animated.Value(0)).current;

  // Gesture bookkeeping kept in refs (PanResponder callbacks close over them).
  const g = React.useRef({
    baseScale: 1,
    curScale: 1,
    baseX: 0,
    baseY: 0,
    curX: 0,
    curY: 0,
    startDist: 0,
    lastTap: 0,
    swiped: 0,
    pinched: false,
  }).current;

  const reset = React.useCallback(() => {
    g.baseScale = 1;
    g.curScale = 1;
    g.baseX = 0;
    g.baseY = 0;
    g.curX = 0;
    g.curY = 0;
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, useNativeDriver: true }),
      Animated.spring(translateX, { toValue: 0, useNativeDriver: true }),
      Animated.spring(translateY, { toValue: 0, useNativeDriver: true }),
    ]).start();
  }, [g, scale, translateX, translateY]);

  const responder = React.useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // The Modal around this asks for the gesture whenever another finger lands.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        g.swiped = 0;
        g.pinched = false;
        const touches = e.nativeEvent.touches;
        if (touches.length < 2) {
          // Track double-tap to reset zoom.
          const now = Date.now();
          if (now - g.lastTap < 300) reset();
          g.lastTap = now;
        }
      },
      onPanResponderStart: () => {
        g.baseScale = g.curScale;
        g.startDist = 0;
      },
      onPanResponderMove: (e, gesture) => {
        const [t0, t1] = e.nativeEvent.touches;
        if (t0 && t1) {
          // Pinch: scale by the change in finger distance.
          const dist = Math.hypot(t0.pageX - t1.pageX, t0.pageY - t1.pageY);
          if (g.startDist === 0) g.startDist = dist;
          const next = Math.min(6, Math.max(1, (g.baseScale * dist) / g.startDist));
          g.curScale = next;
          scale.setValue(next);
          g.pinched = true;
        }
        g.swiped = !g.pinched && Math.abs(gesture.dx) > Math.abs(gesture.dy) ? gesture.dx : 0;
        if (g.curScale > 1) {
          // Pan (only meaningful when zoomed in).
          g.curX = g.baseX + gesture.dx;
          g.curY = g.baseY + gesture.dy;
          translateX.setValue(g.curX);
          translateY.setValue(g.curY);
        }
      },
      onPanResponderRelease: () => {
        g.baseX = g.curX;
        g.baseY = g.curY;
        if (g.curScale > 1) return;
        if (Math.abs(g.swiped) >= SWIPE) onSwipeRef.current(g.swiped < 0 ? 1 : -1);
        else reset();
      },
    }),
  ).current;

  return (
    <View style={{ flex: 1 }} {...responder.panHandlers}>
      <Animated.View style={{ flex: 1, transform: [{ translateX }, { translateY }, { scale }] }}>
        <ServedImage
          url={url}
          name={name}
          full
          resizeMode="contain"
          accessibilityLabel={name}
          style={{ flex: 1 }}
        />
      </Animated.View>
    </View>
  );
}
