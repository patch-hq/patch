import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { isSvg } from '@patch/client';
import { heldTo } from '../../../lib/heldWebView';
import { useBase64, useLocalUri } from '../../../lib/servedFile';
import { textMin, useTheme } from '../../../lib/theme';

type ImageProps = Omit<React.ComponentProps<typeof Image>, 'source'>;

/**
 * An image the server serves, by its bare path. It holds its space until it is ready, and says why if
 * it cannot be had. `name` is the file's own name, for a file that may be an SVG.
 */
export function ServedImage({
  name,
  ...image
}: { url: string; name?: string } & ImageProps): React.ReactElement {
  return name !== undefined && isSvg(name) ? <Drawing {...image} /> : <Picture {...image} />;
}

function Picture({ url, ...image }: { url: string } & ImageProps): React.ReactElement {
  const { uri, error } = useLocalUri(url);
  if (error !== null) return <ImageError error={error} />;
  return uri ? <Image source={{ uri }} {...image} /> : <View style={image.style} />;
}

/** An SVG, drawn by a WebView. It is an `<img>` there, so it runs no script and loads nothing. */
function Drawing({
  url,
  style,
  resizeMode = 'cover',
  accessibilityLabel,
}: { url: string } & ImageProps): React.ReactElement {
  const { base64, error } = useBase64(url);
  if (error !== null) return <ImageError error={error} />;
  const page = `<meta name="viewport" content="width=device-width"><body style="margin:0"><img src="data:image/svg+xml;base64,${base64}" style="display:block;width:100vw;height:100vh;object-fit:${resizeMode === 'contain' ? 'contain' : 'cover'}">`;
  return (
    // Touches belong to what the image sits in: a card, a button or the zoom viewer.
    <View
      pointerEvents="none"
      accessible={accessibilityLabel !== undefined}
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={[style, { overflow: 'hidden' }]}
    >
      {base64 === null ? null : (
        <WebView
          testID="served-svg"
          source={{ html: page }}
          {...heldTo(null)}
          javaScriptEnabled={false}
          style={{ ...StyleSheet.absoluteFill, backgroundColor: 'transparent' }}
        />
      )}
    </View>
  );
}

export function ImageError({ error }: { error: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text testID="served-image-error" style={{ color: colors.red, fontSize: textMin }}>
      {error}
    </Text>
  );
}
