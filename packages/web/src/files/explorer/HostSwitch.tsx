import { hostNameOf, usePresenceStore } from '@patch/client';
import { Check, Server } from 'lucide-react';
import type { JSX } from 'react';
import { useFilesUiStore } from '../filesUiStore.js';
import { useExplorerHost } from './useExplorer.js';

/** One row per host; an offline host is shown but cannot be chosen. */
export function HostSwitch({ onPicked }: { onPicked: () => void }): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const current = useExplorerHost();
  return (
    <>
      {Object.values(hosts).map((h) => (
        <button
          key={h.hostId}
          type="button"
          className={`it${h.hostId === current ? ' on' : ''}${h.online ? '' : ' off'}`}
          disabled={!h.online}
          data-testid="host-option"
          onClick={() => {
            useFilesUiStore.getState().setHost(h.hostId);
            onPicked();
          }}
        >
          <Server size={14} aria-hidden />
          {hostNameOf(h, h.hostId)}
          {h.online ? null : <span className="p">offline</span>}
          {h.hostId === current ? <Check size={14} aria-hidden /> : null}
        </button>
      ))}
    </>
  );
}
