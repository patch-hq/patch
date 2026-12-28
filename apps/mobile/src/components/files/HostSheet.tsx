// The host chip's sheet (spec/15 § Files): the hosts to switch between.

import { hostNameOf, usePresenceStore } from '@patch/client';
import React from 'react';
import { Server } from 'lucide-react-native';
import { Sheet } from '../ui/Sheet';
import { FileRow } from './FileRow';
import { Section } from './Section';

export function HostSheet({
  hostId,
  onHost,
  onClose,
}: {
  hostId: string;
  onHost(hostId: string): void;
  onClose(): void;
}): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  return (
    <Sheet testID="host-sheet" onClose={onClose}>
      <Section title="Hosts">
        {Object.values(hosts)
          .flatMap((h) => {
            const hostName = hostNameOf(h);
            return hostName === null ? [] : [{ h, hostName }];
          })
          .map(({ h, hostName }) => (
            <FileRow
              key={h.hostId}
              testID={`host-${h.hostId}`}
              name={hostName}
              icon={Server}
              detail={h.online ? undefined : 'offline'}
              onPress={() => (h.online ? onHost(h.hostId) : undefined)}
              selected={h.hostId === hostId}
            />
          ))}
      </Section>
    </Sheet>
  );
}
