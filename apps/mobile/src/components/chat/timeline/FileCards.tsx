import React from 'react';
import { useRouter } from 'expo-router';
import { Image, Text, View } from 'react-native';
import { LinkFileView, ViewFileView } from './helpers';
import { formatBytes } from '@patch/wire';
import { openArtifactViewer, openOutside } from '../../ArtifactViewer';
import { fileRoute, folderRoute } from '../../../lib/filesRoutes';
import { radii, space, textMin, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { useLocalUri } from '../../../lib/servedFile';

/**
 * An image the server serves, by its bare path: shown from its linked URL, or from a local copy when
 * the route is relayed. It holds its space until then, and says why if it cannot be had.
 */
export function ServedImage({
  url,
  ...image
}: { url: string } & Omit<React.ComponentProps<typeof Image>, 'source'>): React.ReactElement {
  const colors = useTheme();
  const { uri, error } = useLocalUri(url);
  if (error !== null) {
    return (
      <Text testID="served-image-error" style={{ color: colors.red, fontSize: textMin }}>
        {error}
      </Text>
    );
  }
  return uri ? <Image source={{ uri }} {...image} /> : <View style={image.style} />;
}

/** An image shows inline; a pdf/html file is a row. Either opens the in-app artifact viewer. */
export function ViewFileCard({ view }: { view: ViewFileView }): React.ReactElement {
  const title = view.size !== undefined ? `${view.name} · ${formatBytes(view.size)}` : view.name;
  return (
    <Group style={{ marginBottom: space.sm }}>
      <Row
        testID="view-file"
        accessibilityLabel={`${view.kind === 'file' ? 'Download' : 'View'} ${view.name}`}
        title={title}
        // A downloadable file has no page to view: the system saves it and offers to open it.
        onPress={() =>
          view.kind === 'file'
            ? openOutside(view.url)
            : openArtifactViewer(view.url, view.name, undefined, view.kind === 'html')
        }
      >
        {view.kind === 'image' ? (
          <ServedImage
            url={view.url}
            // The picture's own aspect ratio when the host read it, so the row height is settled before the
            // image loads. 320 is a layout default for a header we do not parse.
            style={{
              width: '100%',
              marginTop: space.sm,
              borderRadius: radii.sm,
              ...(view.width !== undefined && view.height !== undefined
                ? { aspectRatio: view.width / view.height }
                : { height: 320 }),
            }}
            resizeMode="contain"
            accessibilityLabel={view.name}
          />
        ) : null}
      </Row>
    </Group>
  );
}

/** The file lives on the host's disk: the card is its name and path, and opens it in Files. */
export function LinkFileCard({
  link,
  hostId,
}: {
  link: LinkFileView;
  hostId: string | undefined;
}): React.ReactElement {
  const router = useRouter();
  const open = (): void => {
    if (hostId === undefined) return;
    router.push(
      link.isDirectory ? folderRoute(hostId, link.absPath) : fileRoute(hostId, link.absPath),
    );
  };
  return (
    <Group testID="link-file" style={{ marginBottom: space.sm }}>
      <Row
        onPress={hostId === undefined ? undefined : open}
        title={link.size !== undefined ? `${link.name} · ${formatBytes(link.size)}` : link.name}
        titleTestID="link-file-name"
        subtitle={link.absPath}
        subtitleTestID="link-file-path"
      />
    </Group>
  );
}
