// Settings → Usage → Automatic AI jobs: what each job Patch runs on its own has
// used, summed across every host from the hosts' own logs (spec/02 § Automatic
// AI jobs). Mirrors web's AutoJobUsage.

import React from 'react';
import { autoJobUsageLines } from '@patch/wire';
import { usePresenceStore } from '../../stores/presenceStore';
import { SettingsSection } from '../SettingsSection';
import { Row } from './ui';

export function AutoJobUsageSection(): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const lines = autoJobUsageLines(
    Object.values(hosts).flatMap((h) => (h.host?.autoJobUsage ? [h.host.autoJobUsage] : [])),
  );
  return (
    <SettingsSection title="Automatic AI jobs" testID="settings-auto-job-usage">
      {lines.map((l) => (
        <Row
          key={l.job}
          title={l.label}
          subtitle={`This month: ${l.month}\nIn all: ${l.all}`}
          testID={`auto-job-usage-${l.job}`}
        />
      ))}
    </SettingsSection>
  );
}
