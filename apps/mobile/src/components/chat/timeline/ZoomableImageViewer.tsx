import React from 'react';
import { Animated, Dimensions, PanResponder, Pressable, Text, View } from 'react-native';
import { Copy, X } from 'lucide-react-native';
import { copyImageToClipboard } from '../../MessageActions';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fixed, space, textMin, useTheme } from '../../../lib/theme';
import { useLocalUri } from '../../../lib/servedFile';
import { Viewer } from '../../ui/Viewer';

// spec/15 § Composer — a full-screen pinch-zoom viewer inside the app, never a browser tab. One PanResponder
// drives pinch (scale) and drag (pan) on an Animated.Image; a double-tap resets. No native gesture dependency.
export function ZoomableImageViewer({
  url,
  name,
  onClose,
}: {
  url: string;
  name: string;
  onClose: () => void;
}): React.ReactElement {
  const { width, height } = Dimensions.get('window');
  const insets = useSafeAreaInsets();
  const { uri: shown, error } = useLocalUri(url);
  const colors = useTheme();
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
        }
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
        if (g.curScale <= 1) reset();
      },
    }),
  ).current;

  return (
    <Viewer transparent animationType="fade" onClose={onClose}>
      <View style={{ flex: 1, backgroundColor: fixed.lightbox }}>
        <View style={{ flex: 1 }} {...responder.panHandlers}>
          {shown ? (
            <Animated.Image
              source={{ uri: shown }}
              resizeMode="contain"
              accessibilityLabel={name}
              style={{
                width,
                height,
                transform: [{ translateX }, { translateY }, { scale }],
              }}
            />
          ) : error !== null ? (
            <Text
              testID="image-viewer-error"
              style={{
                color: colors.red,
                fontSize: textMin,
                marginTop: insets.top + 72,
                paddingHorizontal: space.md,
              }}
            >
              {error}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close image viewer"
          hitSlop={12}
          style={{
            position: 'absolute',
            top: insets.top + space.md,
            right: 20,
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: fixed.backdrop,
          }}
        >
          <X size={24} color={fixed.onShade} />
        </Pressable>
        <Pressable
          onPress={() => void copyImageToClipboard(url)}
          accessibilityRole="button"
          accessibilityLabel="Copy image"
          hitSlop={12}
          style={{
            position: 'absolute',
            top: insets.top + space.md,
            right: 76,
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: fixed.backdrop,
          }}
        >
          <Copy size={22} color={fixed.onShade} />
        </Pressable>
      </View>
    </Viewer>
  );
}
