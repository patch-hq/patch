import React from 'react';
import {
  Image,
  PixelRatio,
  StyleSheet,
  View,
  type ImageResizeMode,
  type LayoutRectangle,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { isSvg, sizedUrl } from '@patch/client';
import { heldTo } from '../../../lib/heldWebView';
import { forgetServed, useBase64, useLocalUri } from '../../../lib/servedFile';
import { ImageWait } from './ImageWait';

/** The shortest side, in points, that has room for ImageWait's words. */
const ROOM_FOR_WORDS = 160;

interface Shown {
  address: string;
  resizeMode: ImageResizeMode;
  accessibilityLabel: string | undefined;
  /** What to draw over the box until the image is there. */
  wait: (failed: boolean) => React.ReactElement;
}

/**
 * An image the server serves, by its bare path: a copy the size it is drawn, or with `full` the original on
 * the viewer's dark ground. It holds its space until it is ready, and says so if it cannot be had.
 * `name` is the file's own name, for a file that may be an SVG.
 */
export function ServedImage({
  url,
  name,
  style,
  full = false,
  resizeMode = 'cover',
  accessibilityLabel,
}: {
  url: string;
  name?: string;
  style?: StyleProp<ViewStyle>;
  full?: boolean;
  resizeMode?: ImageResizeMode;
  accessibilityLabel?: string;
}): React.ReactElement {
  const [box, setBox] = React.useState<LayoutRectangle | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const Content = name !== undefined && isSvg(name) ? Drawing : Picture;
  const address = full || box === null ? url : sizedUrl(url, box.width, PixelRatio.get());
  return (
    <View
      testID="served-image"
      collapsable={false}
      onLayout={(e) => setBox(e.nativeEvent.layout)}
      style={[{ overflow: 'hidden' }, style]}
    >
      {box === null ? null : (
        <Content
          key={attempt}
          address={address}
          resizeMode={resizeMode}
          accessibilityLabel={accessibilityLabel}
          wait={(failed) => (
            <ImageWait
              error={failed ? 'Could not load this image' : null}
              small={Math.min(box.width, box.height) < ROOM_FOR_WORDS}
              onShade={full}
              onRetry={() => {
                forgetServed(address);
                setAttempt((n) => n + 1);
              }}
            />
          )}
        />
      )}
    </View>
  );
}

function Picture({ address, resizeMode, accessibilityLabel, wait }: Shown): React.ReactElement {
  const { uri, error } = useLocalUri(address);
  const [drawn, setDrawn] = React.useState(false);
  const [undrawable, setUndrawable] = React.useState(false);
  return (
    <>
      {uri === null ? null : (
        <Image
          source={{ uri }}
          resizeMode={resizeMode}
          accessibilityLabel={accessibilityLabel}
          onLoad={() => setDrawn(true)}
          onError={() => setUndrawable(true)}
          style={StyleSheet.absoluteFill}
        />
      )}
      {drawn ? null : wait(error !== null || undrawable)}
    </>
  );
}

/** An SVG, drawn by a WebView. It is an `<img>` there, so it runs no script and loads nothing. */
function Drawing({ address, resizeMode, accessibilityLabel, wait }: Shown): React.ReactElement {
  const { base64, error } = useBase64(address);
  const page = `<meta name="viewport" content="width=device-width"><body style="margin:0"><img src="data:image/svg+xml;base64,${base64}" style="display:block;width:100vw;height:100vh;object-fit:${resizeMode === 'contain' ? 'contain' : 'cover'}">`;
  if (base64 === null) return wait(error !== null);
  return (
    // Touches belong to what the image sits in: a card, a button or the zoom viewer.
    <View
      pointerEvents="none"
      accessible={accessibilityLabel !== undefined}
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={StyleSheet.absoluteFill}
    >
      <WebView
        testID="served-svg"
        source={{ html: page }}
        {...heldTo(null)}
        javaScriptEnabled={false}
        style={{ ...StyleSheet.absoluteFill, backgroundColor: 'transparent' }}
      />
    </View>
  );
}
