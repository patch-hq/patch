// Settings → Hosts (design/settings-hosts): Add a host, then one accordion row
// per host — a presence dot, its name, its platform and whether it is online.
// Opening a row shows that host's problems with their fixes, its name, version,
// tools and Remove (HostDetails).
//
// A host that has not reported yet is shown as awaiting its first report,
// never given a fabricated name or platform. Every edit is addressed to that
// host and refused up front, naming it, when it cannot hear it.

import { useLinkDown, usePresenceStore, type HostPresence } from '@patch/client';
import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { hostSubtitle } from '../../lib/hostLabels';
import { AddHost } from './AddHost';
import { HostDetails } from './HostDetails';
import { NoticeRow, sortedHosts } from './hostText';
import { Row } from '../ui/Row';
import { Dot, SettingsButton } from './ui';

/** Add a host: the button, and its install command and pairing code once opened. */
export function HostAdd(): React.ReactElement {
  const [adding, setAdding] = React.useState(false);
  return adding ? (
    <AddHost onClose={() => setAdding(false)} />
  ) : (
    <Row
      title="Add a host"
      right={
        <SettingsButton
          testID="add-host"
          label="Add a host"
          variant="quiet"
          onPress={() => setAdding(true)}
        />
      }
    />
  );
}

/** Every registered host, one accordion row each; the host named in the route starts open. */
export function HostsList(): React.ReactElement {
  const { hostId } = useLocalSearchParams<{ hostId?: string }>();
  const hosts = usePresenceStore((s) => s.hosts);
  const [open, setOpen] = React.useState<ReadonlySet<string>>(
    () => new Set(hostId ? [hostId] : []),
  );
  const toggle = (id: string): void =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const rows = sortedHosts(hosts);
  return (
    <>
      {rows.length === 0 ? (
        <NoticeRow testID="hosts-empty" text="No hosts yet" />
      ) : (
        rows.map((h) => (
          <HostRow key={h.host.hostId} {...h} open={open.has(h.host.hostId)} onToggle={toggle} />
        ))
      )}
    </>
  );
}

function HostRow({
  host,
  name,
  open,
  onToggle,
}: {
  host: HostPresence;
  name: string;
  open: boolean;
  onToggle: (hostId: string) => void;
}): React.ReactElement {
  const linkDown = useLinkDown();
  return (
    <>
      <Row
        testID={`host-${host.hostId}`}
        accessibilityLabel={name}
        onPress={() => onToggle(host.hostId)}
        leading={linkDown ? undefined : <Dot on={host.online} />}
        title={name}
        titleTestID={`host-${host.hostId}-name`}
        subtitle={hostSubtitle(host, linkDown)}
        subtitleTestID={`host-${host.hostId}-status`}
      />
      {open ? <HostDetails host={host} name={name} /> : null}
    </>
  );
}
