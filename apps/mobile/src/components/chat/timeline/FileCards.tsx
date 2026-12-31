import React from 'react';
import {
  useOpenPreview,
  viewFilePreview,
  type LinkFileView,
  type ViewFileView,
} from '@patch/client';
import { formatBytes } from '@patch/wire';
import { openArtifactViewer, openOutside } from '../../ArtifactViewer';
import { useOpenFile, useOpenFolder } from '../../../lib/workspace';
import { radii, space } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { SoundCard } from './SoundCard';
import { ServedImage } from './ServedImage';

/** An image shows inline, a sound plays inline, and any other file is a row. One with a preview opens in the chat's gallery. */
export function ViewFileCard({ view }: { view: ViewFileView }): React.ReactElement {
  const openPreview = useOpenPreview();
  if (view.kind === 'audio') return <SoundCard url={view.url} name={view.name} />;
  const preview = viewFilePreview(view);
  const open = (): void => {
    if (preview) openPreview(preview.url);
    // No page to view: the system saves it and offers to open it.
    else if (view.kind === 'file') openOutside(view.url);
    else openArtifactViewer(view.url, view.name, undefined, false);
  };
  const title = view.size !== undefined ? `${view.name} · ${formatBytes(view.size)}` : view.name;
  return (
    <Group style={{ marginBottom: space.sm }}>
      <Row
        testID="view-file"
        accessibilityLabel={`${view.kind === 'file' && !preview ? 'Download' : 'View'} ${view.name}`}
        title={title}
        onPress={open}
      >
        {view.kind === 'image' ? (
          <ServedImage
            url={view.url}
            name={view.name}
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
  const openFile = useOpenFile();
  const openFolder = useOpenFolder();
  const open = (): void => {
    if (hostId === undefined) return;
    if (link.isDirectory) openFolder(hostId, link.absPath);
    else openFile(hostId, link.absPath);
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
