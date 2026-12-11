// Settings → Hosts (spec/02 § Host identity, spec/11 § Host installation).
//
// Every host registered to the account as a list; opening one shows its name,
// what is wrong with it and the few things that can be changed.
//
// State comes from the live host reports. A host that has not reported yet
// is shown as awaiting its first report rather than being given a fabricated
// name or an assumed platform: unknown must never render as known.

import type { JSX } from 'react';
import { useState } from 'react';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { AddHost } from './AddHost.js';
import { HostRow } from './HostRow.js';
import { sortHosts } from './hostScope.js';
import { ThisMacInstall } from './ThisMacInstall.js';
import { Group, Note, SettingsPage, useRequestedHost } from './ui.js';

export function HostsPage(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const requested = useRequestedHost();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(requested ? [requested] : []));
  const [asked, setAsked] = useState(requested);
  if (requested !== asked) {
    setAsked(requested);
    if (requested) setOpen((was) => new Set(was).add(requested));
  }
  const [adding, setAdding] = useState(false);
  const rows = sortHosts(Object.values(hosts));

  const toggle = (hostId: string): void =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(hostId)) next.add(hostId);
      return next;
    });

  return (
    <SettingsPage
      intro="The computers that run your chats."
      title="Hosts"
      testid="settings-hosts"
      actions={
        <button
          type="button"
          className="btn btn-primary"
          data-testid="add-host"
          disabled={adding}
          onClick={() => setAdding(true)}
        >
          Add a host
        </button>
      }
    >
      {adding ? <AddHost onClose={() => setAdding(false)} /> : null}
      <ThisMacInstall />
      <Group testid="hosts-list">
        {rows.length === 0 ? (
          <Note testid="hosts-empty">No hosts yet</Note>
        ) : (
          rows.map((h) => (
            <HostRow
              key={h.hostId}
              host={h}
              open={open.has(h.hostId)}
              onToggle={() => toggle(h.hostId)}
            />
          ))
        )}
      </Group>
    </SettingsPage>
  );
}
