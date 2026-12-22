// The host chip's sheet (spec/15 § Files): the hosts, that host's places, and a box to go to a folder.

import { hostNameOf, usePresenceStore, usePlacesStore, usePins } from '@patch/client';
import React from 'react';
import { Text, TextInput } from 'react-native';
import { Folder, Server } from 'lucide-react-native';
import { Sheet } from '../ui/Sheet';
import { absoluteFrom } from '../../lib/typedPath';
import { tilde } from '../../lib/filePaths';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { FileRow } from './FileRow';
import { Section } from './Section';

export function HostSheet({
  hostId,
  onHost,
  onFolder,
  onClose,
}: {
  hostId: string;
  onHost(hostId: string): void;
  /** A typed or chosen folder, to open. Rejects with why it cannot. */
  onFolder(path: string): Promise<void>;
  onClose(): void;
}): React.ReactElement {
  const colors = useTheme();
  const hosts = usePresenceStore((s) => s.hosts);
  const places = usePlacesStore((s) => s.byHost[hostId]);
  const pins = usePins(hostId);
  const [typed, setTyped] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const home = places?.home ?? null;
  const name = hostNameOf(hosts[hostId], hostId);

  const go = (text: string): void => {
    const path = absoluteFrom(text, home);
    if (path === null) {
      setError('Type an absolute path, like /etc or ~/projects');
      return;
    }
    onFolder(path).then(
      () => setError(null),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <Sheet testID="host-sheet" onClose={onClose}>
      <Section title="Hosts">
        {Object.values(hosts).map((h) => (
          <FileRow
            key={h.hostId}
            testID={`host-${h.hostId}`}
            name={hostNameOf(h, h.hostId)}
            icon={Server}
            detail={h.online ? undefined : 'offline'}
            onPress={() => (h.online ? onHost(h.hostId) : undefined)}
            selected={h.hostId === hostId}
          />
        ))}
      </Section>
      <Section title={`Places on ${name}`}>
        {[
          ...(places?.places ?? []).map((p) => ({ label: p.label, path: p.path })),
          ...pins.map((path) => ({ label: path.slice(path.lastIndexOf('/') + 1) || '/', path })),
        ].map((p) => (
          <FileRow
            key={p.path}
            name={p.label}
            icon={Folder}
            detail={tilde(p.path, home)}
            chevron
            onPress={() => go(p.path)}
          />
        ))}
      </Section>
      <TextInput
        testID="go-to-folder"
        value={typed}
        onChangeText={setTyped}
        onSubmitEditing={() => go(typed)}
        placeholder="Go to a folder, e.g. /etc"
        placeholderTextColor={colors.inkFaint}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        style={{
          marginTop: space.lg,
          ...typography.body,
          color: colors.ink,
          borderWidth: 1,
          borderColor: colors.divider,
          borderRadius: radii.md,
          padding: space.md,
        }}
      />
      {error ? (
        <Text style={{ ...typography.meta, color: colors.red, marginTop: space.sm }}>{error}</Text>
      ) : null}
    </Sheet>
  );
}
