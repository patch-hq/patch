import type { JSX } from 'react';
import { shortcutLabel } from '../../../lib/shortcuts.js';
import { useUiStore } from '../../../stores/uiStore.js';

interface Props {
  isNew: boolean;
  dirty: boolean;
  saving: boolean;
  testing: boolean;
  onTest(): void;
  onDelete(): void;
}

/** Pinned to the bottom of the tab: the form scrolls, these do not. */
export function ActionBar({ isNew, dirty, saving, testing, onTest, onDelete }: Props): JSX.Element {
  const confirm = useUiStore((s) => s.confirm);
  return (
    <div className="je-bar">
      {/* Dead while its request is in flight: both the click and the chord reach submit, and a
          second press before the POST returns would create the job twice. */}
      <button
        type="submit"
        className="primary-btn"
        data-testid="job-save"
        disabled={saving}
        title={shortcutLabel('⌘↵')}
      >
        {isNew ? 'Create' : 'Save'}
      </button>
      {!isNew ? (
        <button
          type="button"
          className="secondary-btn"
          data-testid="job-run-now"
          disabled={testing}
          onClick={onTest}
        >
          {dirty ? 'Test run' : 'Run now'}
        </button>
      ) : null}
      <span className="je-bar-gap" />
      {!isNew ? (
        <button
          type="button"
          className="danger-btn"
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
