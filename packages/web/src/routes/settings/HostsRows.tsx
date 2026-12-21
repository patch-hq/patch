// The Hosts rows: the list of hosts, and adding one.

import { usePresenceStore } from '@patch/client';
import type { JSX } from 'react';
import { useState } from 'react';
import { AddHost } from './AddHost.js';
import { HostRow } from './HostRow.js';
import { sortHosts } from './hostScope.js';
import { Group, Note, Row, useRequestedHost } from './ui.js';

/** Every host registered to the account; opening one shows its name, what is wrong with it and the few things that can change. */
export function HostsListRows(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const requested = useRequestedHost();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(requested ? [requested] : []));
  const [asked, setAsked] = useState(requested);
  if (requested !== asked) {
    setAsked(requested);
    if (requested) setOpen((was) => new Set(was).add(requested));
  }
  const rows = sortHosts(Object.values(hosts));
  const toggle = (hostId: string): void =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(hostId)) next.add(hostId);
      return next;
    });
  return rows.length === 0 ? (
    <Note testid="hosts-empty">No hosts yet</Note>
  ) : (
    <>
      {rows.map((h) => (
        <HostRow
          key={h.hostId}
          host={h}
          open={open.has(h.hostId)}
          onToggle={() => toggle(h.hostId)}
        />
      ))}
    </>
  );
}

export function HostAddRow(): JSX.Element {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Group>
        <Row title="Add a host" testid="host-add">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="add-host"
            disabled={adding}
            onClick={() => setAdding(true)}
          >
            Add a host
          </button>
        </Row>
      </Group>
      {adding ? <AddHost onClose={() => setAdding(false)} /> : null}
    </>
  );
}
