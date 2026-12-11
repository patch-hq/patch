// The optional voice components a host can download (spec/02 § Optional
// components): installed, removed and shown downloading, per host.

import type { JSX } from 'react';
import { componentTaskId } from '../../lib/componentTasks.js';
import { useAppTasksStore } from '../../stores/appTasksStore.js';
import type { HostPresence } from '../../stores/presenceStore.js';
import { sendToHost } from './hostWrite.js';
import { Group, Row } from './ui.js';

const COMPONENT_NAME: Record<string, string> = {
  kokoro: 'Read aloud',
  whisper: 'Voice typing',
};

/** A component's state in words a person reads, not the wire value. */
function stateLabel(state: string): string {
  const spaced = state.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** `1_500_000_000` as `1.5 GB`; under a gigabyte, whole megabytes. */
function sizeLabel(bytes: number): string {
  return bytes >= 1_000_000_000
    ? `${(bytes / 1_000_000_000).toFixed(1).replace(/\.0$/, '')} GB`
    : `${Math.round(bytes / 1_000_000)} MB`;
}

export function HostComponents({ host }: { host: HostPresence }): JSX.Element | null {
  // Component downloads are the bell's tasks; this reads the same rows.
  const tasks = useAppTasksStore((s) => s.tasks);
  const components = host.host?.components ?? [];
  if (components.length === 0) return null;
  const send = (type: 'host.component_install' | 'host.component_remove', componentId: string) =>
    sendToHost(host, { type, hostId: host.hostId, componentId });
  return (
    <Group label="Voice" testid={`host-${host.hostId}-components`}>
      {components.map((c) => {
        const progress = tasks.find((t) => t.id === componentTaskId(host.hostId, c.id))?.progress;
        const state =
          c.state === 'downloading'
            ? progress == null
              ? 'Downloading'
              : `Downloading ${Math.round(progress * 100)}%`
            : stateLabel(c.state);
        return (
          <Row
            key={c.id}
            testid={`host-${host.hostId}-component-${c.id}`}
            title={COMPONENT_NAME[c.id] ?? c.label}
            sub={[state, c.state === 'not-installed' ? sizeLabel(c.bytes) : null, c.error ?? null]
              .filter(Boolean)
              .join(' · ')}
          >
            {c.state === 'not-installed' || c.state === 'failed' ? (
              <button
                type="button"
                className="set-btn"
                data-testid={`host-${host.hostId}-component-${c.id}-install`}
                onClick={() => send('host.component_install', c.id)}
              >
                Install
              </button>
            ) : c.state === 'installed' ? (
              <button
                type="button"
                className="set-btn ghost"
                data-testid={`host-${host.hostId}-component-${c.id}-remove`}
                onClick={() => send('host.component_remove', c.id)}
              >
                Remove
              </button>
            ) : null}
          </Row>
        );
      })}
    </Group>
  );
}
