// The artifact viewer's share panel (spec/15 § Artifacts): off, only signed-in
// viewers can open the page; on, a link anyone can open, until it is turned off.

import React, { useEffect, useState } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { api } from '../api/rest';
import { apiUrl } from '../config';
import type { ArtifactKey } from '../lib/pads';
import { radii, space, typography, useTheme } from '../lib/theme';

export function ArtifactSharePanel({
  artifact,
  onShared,
}: {
  artifact: ArtifactKey;
  onShared: (shared: boolean) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const apply = (next: { url: string | null }): void => {
    setUrl(next.url);
    onShared(next.url !== null);
  };
  useEffect(() => {
    api
      .getArtifactShare(artifact.chatId, artifact.artifactId)
      .then(apply, (e: Error) => setError(e.message));
  }, [artifact.chatId, artifact.artifactId]);

  const set = (shared: boolean): void => {
    setBusy(true);
    setError(null);
    setCopied(false);
    api
      .setArtifactShare(artifact.chatId, artifact.artifactId, shared)
      .then(apply, (e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const link = url ? apiUrl(url) : null;

  return (
    <View
      testID="artifact-share-panel"
      style={{
        gap: space.sm,
        padding: space.md,
        borderBottomWidth: 1,
        borderColor: colors.divider,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={{ ...typography.body, color: colors.ink, flex: 1 }}>Anyone with the link</Text>
        <Switch
          testID="artifact-share-toggle"
          value={url != null}
          disabled={url === undefined || busy}
          onValueChange={set}
        />
      </View>
      {link ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <Text
            testID="artifact-share-url"
            selectable
            numberOfLines={1}
            style={{ ...typography.body, color: colors.ink2, flex: 1 }}
          >
            {link}
          </Text>
          <Pressable
            testID="artifact-share-copy"
            accessibilityRole="button"
            onPress={() =>
              void Clipboard.setStringAsync(link).then(
                () => setCopied(true),
                (e: Error) => setError(e.message),
              )
            }
            style={{
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              borderWidth: 1,
              borderColor: colors.divider,
              borderRadius: radii.md,
            }}
          >
            <Text style={{ ...typography.label, color: colors.ink }}>
              {copied ? 'Copied' : 'Copy'}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {error ? (
        <Text testID="artifact-share-error" style={{ ...typography.body, color: colors.red }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}
