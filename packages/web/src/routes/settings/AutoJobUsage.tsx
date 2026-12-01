// Settings → Usage → Automatic AI jobs: what each job Patch runs on its own has
// used, summed across every host, from the hosts' own logs (spec/02 § Automatic
// AI jobs). A signed-in account shows tokens and says subscription; an API key
// shows dollars.

import type { JSX } from 'react';
import { autoJobUsageLines } from '@patch/wire';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { Group, Row } from './ui.js';

export function AutoJobUsage(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const lines = autoJobUsageLines(
    Object.values(hosts).flatMap((h) => (h.host?.autoJobUsage ? [h.host.autoJobUsage] : [])),
  );
  return (
    <Group label="Automatic AI jobs" testid="settings-auto-job-usage">
      {lines.map((l) => (
        <Row key={l.job} title={l.label} testid={`auto-job-usage-${l.job}`}>
          <span className="set-sub">{`This month: ${l.month}`}</span>
          <span className="set-sub">{`In all: ${l.all}`}</span>
        </Row>
      ))}
    </Group>
  );
}
