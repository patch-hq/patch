// Settings → Hosts (design/settings-hosts): Add a host, then one accordion row
// per host — a presence dot, its name, its platform and whether it is online.
// Opening a row shows that host's problems with their fixes, its name, version,
// tools and Remove (HostDetails).
//
// A host that has not reported yet is shown as awaiting its first report,
// never given a fabricated name or platform. Every edit is addressed to that
// host and refused up front, naming it, when it cannot hear it.

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore';
import { hostSubtitle } from '../../lib/hostLabels';
import { SettingsSection } from '../SettingsSection';
import { AddHost } from './AddHost';
import { HostDetails } from './HostDetails';
import { NoticeRow, hostName, sortedHosts } from './HostSwitcher';
import { SettingsPage } from './SettingsPage';
import { Row } from '../ui/Row';
import { Dot, SettingsButton } from './ui';

export function HostsPage(): React.ReactElement {
  const [adding, setAdding] = React.useState(false);
  return (
    <SettingsPage
      title="Hosts"
      testID="settings-page-hosts"
      right={
        adding ? null : (
          <SettingsButton testID="add-host" label="Add a host" onPress={() => setAdding(true)} />
        )
      }
    >
      {adding ? <AddHost onClose={() => setAdding(false)} /> : null}
      <HostsSection />
    </SettingsPage>
  );
}

/** Every registered host, one accordion row each; the host named in the route starts open. */
export function HostsSection(): React.ReactElement {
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
    <SettingsSection testID="settings-hosts">
      {rows.length === 0 ? (
        <NoticeRow testID="hosts-empty" text="No hosts yet" />
      ) : (
        rows.map((h) => (
          <HostRow key={h.hostId} host={h} open={open.has(h.hostId)} onToggle={toggle} />
        ))
      )}
    </SettingsSection>
  );
}

function HostRow({
  host,
  open,
  onToggle,
}: {
  host: HostPresence;
  open: boolean;
  onToggle: (hostId: string) => void;
}): React.ReactElement {
  return (
    <>
      <Row
        testID={`host-${host.hostId}`}
        accessibilityLabel={hostName(host)}
        onPress={() => onToggle(host.hostId)}
        leading={<Dot on={host.online} />}
        title={hostName(host)}
        titleTestID={`host-${host.hostId}-name`}
        subtitle={hostSubtitle(host)}
        subtitleTestID={`host-${host.hostId}-status`}
      />
      {open ? <HostDetails host={host} /> : null}
    </>
  );
}
