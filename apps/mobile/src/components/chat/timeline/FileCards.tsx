import React from 'react';
import { Image, Linking, Pressable, Text, View } from 'react-native';
import { LinkFileView, ViewFileView, formatBytes } from './helpers';
import { apiUrl } from '../../../config';
import { openArtifactViewer } from '../../ArtifactViewer';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { useLocalUri } from '../../../lib/servedFile';

/** An image the server serves: shown from its URL, or from a local copy when the route is relayed. */
export function ServedImage({
  url,
  ...image
}: { url: string } & Omit<
  React.ComponentProps<typeof Image>,
  'source'
>): React.ReactElement | null {
  const { uri } = useLocalUri(url);
  return uri ? <Image source={{ uri }} {...image} /> : null;
}

// An image shows inline; a pdf/html file is a card. Either opens the in-app
// artifact viewer, the one place a served page opens on mobile.
export function ViewFileCard({ view }: { view: ViewFileView }): React.ReactElement {
  const colors = useTheme();
  const url = apiUrl(view.url);
  return (
    <Pressable
      testID="view-file"
      accessibilityRole="button"
      accessibilityLabel={`${view.kind === 'file' ? 'Download' : 'View'} ${view.name}`}
      // A downloadable file has no page to view: hand its attachment URL to
      // the system, which saves it and offers to open it.
      onPress={() =>
        view.kind === 'file' ? void Linking.openURL(url) : openArtifactViewer(url, view.name)
      }
      style={{
        backgroundColor: colors.paperRaised,
        borderColor: colors.lineSoft,
        borderWidth: 1,
        borderRadius: radii.lg,
        padding: space.sm,
        marginBottom: space.sm,
      }}
    >
      <Text style={{ ...typography.meta, color: colors.ink3, marginBottom: space.xs }}>
        {view.size !== undefined ? `${view.name} · ${formatBytes(view.size)}` : view.name}
      </Text>
      {view.kind === 'image' ? (
        <ServedImage
          url={url}
          // The picture's own aspect ratio when the host read it, so the row height is settled before the
          // image loads. 320 is a layout default for a header we do not parse.
          style={
            view.width !== undefined && view.height !== undefined
              ? { width: '100%', aspectRatio: view.width / view.height, borderRadius: radii.sm }
              : { width: '100%', height: 320, borderRadius: radii.sm }
          }
          resizeMode="contain"
          accessibilityLabel={view.name}
        />
      ) : null}
    </Pressable>
  );
}

// The file lives on the host's disk, so on a phone the card is the name and
// path alone — nothing to open here.
export function LinkFileCard({ link }: { link: LinkFileView }): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="link-file"
      style={{
        backgroundColor: colors.paperRaised,
        borderColor: colors.lineSoft,
        borderWidth: 1,
        borderRadius: radii.lg,
        padding: space.sm,
        marginBottom: space.sm,
      }}
    >
      <Text testID="link-file-name" style={{ ...typography.meta, color: colors.ink }}>
        {link.size !== undefined ? `${link.name} · ${formatBytes(link.size)}` : link.name}
      </Text>
      <Text
        testID="link-file-path"
        selectable
        style={{ ...typography.meta, color: colors.ink3, marginTop: space.xs }}
      >
        {link.absPath}
      </Text>
    </View>
  );
}
