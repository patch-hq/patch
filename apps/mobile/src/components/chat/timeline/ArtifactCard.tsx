import React from 'react';
import { type ChatEventEntry } from '@patch/client';
import { type Href, useRouter } from 'expo-router';
import { LayoutTemplate } from 'lucide-react-native';
import { apiUrl } from '../../../config';
import { space, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { artifactKey, openArtifactTarget } from '../../../lib/pads';
import { openArtifactViewer } from '../../ArtifactViewer';

/** An artifact the agent made: its title and source file; a tap opens the in-app viewer. */
export function ArtifactCard({ entry }: { entry: ChatEventEntry }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  return (
    <Group testID="artifact-card-cell" style={{ marginBottom: space.sm }}>
      <Row
        testID="artifact-card"
        accessibilityLabel={`Open artifact ${entry.artifactTitle ?? ''}`}
        leading={<LayoutTemplate size={16} color={colors.ink2} />}
        title={entry.artifactTitle}
        subtitle={entry.artifactPath}
        onPress={() =>
          openArtifactTarget(
            entry.artifactUrl ?? '',
            entry.artifactTitle ?? '',
            { pushRoute: (r) => router.push(r as Href), viewer: openArtifactViewer },
            apiUrl,
            artifactKey(entry.artifactRef),
          )
        }
      />
    </Group>
  );
}
