// Add a computer or server: the one command to run on it, and what it reports
// as it installs (spec/14 § Settings → Hosts).

import type { JSX } from 'react';
import { JoinPanel, useJoin } from '../../components/AddMachine.js';
import { Group } from './ui.js';

export function AddHost({ onClose }: { onClose: () => void }): JSX.Element {
  // The same command the first-run step shows, minted by the server with a
  // single-use code (spec/11 § Host installation).
  const join = useJoin();
  return (
    <Group label="Add a host" testid="add-host-panel">
      <div className="set-row stack">
        <JoinPanel join={join} />
      </div>
      <div className="set-row set-form-actions">
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="add-host-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </Group>
  );
}
