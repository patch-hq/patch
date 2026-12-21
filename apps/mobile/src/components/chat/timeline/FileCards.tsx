import React from 'react';
import { Image, Linking } from 'react-native';
import { LinkFileView, ViewFileView } from './helpers';
import { formatBytes } from '@patch/wire';
import { apiUrl } from '../../../config';
import { openArtifactViewer } from '../../ArtifactViewer';
import { radii, space } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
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

/** An image shows inline; a pdf/html file is a row. Either opens the in-app artifact viewer. */
export function ViewFileCard({ view }: { view: ViewFileView }): React.ReactElement {
  const url = apiUrl(view.url);
  const title = view.size !== undefined ? `${view.name} · ${formatBytes(view.size)}` : view.name;
  return (
    <Group style={{ marginBottom: space.sm }}>
      <Row
        testID="view-file"
        accessibilityLabel={`${view.kind === 'file' ? 'Download' : 'View'} ${view.name}`}
        title={title}
        // A downloadable file has no page to view: the system saves it and offers to open it.
        onPress={() =>
          view.kind === 'file' ? void Linking.openURL(url) : openArtifactViewer(url, view.name)
        }
      >
        {view.kind === 'image' ? (
          <ServedImage
            url={url}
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

/** The file lives on the host's disk, so on a phone the card is the name and path alone. */
export function LinkFileCard({ link }: { link: LinkFileView }): React.ReactElement {
  return (
    <Group testID="link-file" style={{ marginBottom: space.sm }}>
      <Row
        title={link.size !== undefined ? `${link.name} · ${formatBytes(link.size)}` : link.name}
        titleTestID="link-file-name"
        subtitle={link.absPath}
        subtitleTestID="link-file-path"
      />
    </Group>
  );
}
