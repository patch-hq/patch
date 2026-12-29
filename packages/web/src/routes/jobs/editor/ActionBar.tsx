import type { JSX } from 'react';
import { shortcutLabel } from '../../../lib/shortcuts.js';
import { useUiStore } from '../../../stores/uiStore.js';

interface Props {
  isNew: boolean;
  saving: boolean;
  testing: boolean;
  /** The last "Run now" was accepted by the server. */
  started: boolean;
  onTest(): void;
  onDelete(): void;
}

/** Pinned to the bottom of the tab: the form scrolls, these do not. */
export function ActionBar({
  isNew,
  saving,
  testing,
  started,
  onTest,
  onDelete,
}: Props): JSX.Element {
  const confirm = useUiStore((s) => s.confirm);
  return (
    <div className="je-bar">
      {/* Dead while its request is in flight: both the click and the chord reach submit, and a
          second press before the POST returns would create the job twice. */}
      <button
        type="submit"
        className="btn btn-primary btn-lg"
        data-testid="job-save"
        disabled={saving}
        title={shortcutLabel('⌘↵')}
      >
        {isNew ? 'Create' : 'Save'}
      </button>
      {!isNew ? (
        <button
          type="button"
          className="btn btn-lg"
          data-testid="job-run-now"
          disabled={testing}
          onClick={onTest}
        >
          {testing ? 'Starting…' : 'Run now'}
        </button>
      ) : null}
      {started && !testing ? (
        <span className="je-started" role="status" data-testid="job-run-started">
          Started
        </span>
      ) : null}
      <span className="je-bar-gap" />
      {!isNew ? (
        <button
          type="button"
          className="btn btn-danger btn-lg"
          data-testid="job-delete"
          onClick={() => {
            void confirm({
              title: 'Delete job',
              message: 'Delete this job?',
              confirmLabel: 'Delete',
              danger: true,
            }).then((ok) => {
              if (ok) onDelete();
            });
          }}
        >
          Delete
        </button>
      ) : null}
    </div>
  );
}
