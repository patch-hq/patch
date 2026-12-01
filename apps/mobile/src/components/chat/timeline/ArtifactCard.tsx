import React from 'react';
import type { ChatEventEntry } from '../../../stores/chatStore';
import { type Href, useRouter } from 'expo-router';
import { LayoutTemplate } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { apiUrl } from '../../../config';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import { openArtifactTarget } from '../../../lib/pads';
import { openArtifactViewer } from '../../ArtifactViewer';

// spec/15 § Artifacts — title and source filename; a tap opens the in-app viewer.
export function ArtifactCard({ entry }: { entry: ChatEventEntry }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // No `flex: 1` in the row: on Android in the inverted list it was measured against the cell and
  // drew as a tall blank oval over the next message.
  return (
    <View testID="artifact-card-cell" style={{ alignSelf: 'stretch', marginBottom: space.sm }}>
      <Pressable
        testID="artifact-card"
        accessibilityRole="button"
        accessibilityLabel={`Open artifact ${entry.artifactTitle ?? ''}`}
        onPress={() =>
          openArtifactTarget(
            entry.artifactUrl ?? '',
            entry.artifactTitle ?? '',
            { pushRoute: (r) => router.push(r as Href), viewer: openArtifactViewer },
            apiUrl,
          )
        }
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          alignSelf: 'flex-start',
          maxWidth: '100%',
          gap: space.sm,
          backgroundColor: colors.paperRaised,
          borderColor: colors.lineSoft,
          borderWidth: 1,
          borderRadius: radii.md,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
        }}
      >
        <LayoutTemplate size={16} color={colors.ink2} />
        <View style={{ flexShrink: 1 }}>
          <Text style={{ ...typography.meta, fontFamily: fonts.bodyMedium, color: colors.ink }}>
            {entry.artifactTitle}
          </Text>
          <Text style={{ ...typography.meta, color: colors.ink3 }}>{entry.artifactPath}</Text>
        </View>
      </Pressable>
    </View>
  );
}
