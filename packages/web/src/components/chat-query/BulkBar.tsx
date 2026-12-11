// The bulk actions for what a lifecycle view has selected (spec/04 § Bulk
// actions). "Select all N" selects the query, not the rows loaded; if chats
// moved in or out since the count was shown the server refuses, and the bar
// says the new count and asks again before acting on it.
import { useState, type JSX } from 'react';
import { errorCopy, type BulkAction, type ChatQuery } from '@patch/wire';
import { api, ApiError } from '../../api/rest.js';
import {
  NO_SELECTION,
  selectAll,
  selectedCount,
  targetOf,
  withTotal,
  type Selection,
} from '../../lib/chatQuerySelection.js';
import { useUiStore } from '../../stores/uiStore.js';

const ACTION_LABEL: Record<BulkAction, string> = {
  archive: 'Archive',
  unarchive: 'Unarchive',
  delete: 'Delete',
  restore: 'Restore',
  hide: 'Hide',
  show: 'Show',
};

export function BulkBar({
  query,
  actions,
  total,
  selection,
  onChange,
}: {
  query: ChatQuery;
  actions: readonly BulkAction[];
  total: number | null;
  selection: Selection;
  onChange: (s: Selection) => void;
}): JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const [changedTo, setChangedTo] = useState<number | null>(null);
  const count = selectedCount(selection);
  if (count === 0 && changedTo === null) return null;

  async function run(action: BulkAction, sel: Selection): Promise<void> {
    setBusy(true);
    try {
      const res = await api.bulkChats({ action, target: targetOf(sel, query) });
      onChange(NO_SELECTION);
      setChangedTo(null);
      if (res.skipped.length > 0) {
        useUiStore.getState().pushError(errorCopy.failed(action), {
          detail: `${res.skipped.length} of ${res.done + res.skipped.length} chats skipped`,
        });
      }
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { total?: number } | null) : null;
      if (err instanceof ApiError && err.status === 409 && typeof body?.total === 'number') {
        setChangedTo(body.total);
        onChange(withTotal(sel, body.total));
      } else {
        useUiStore
          .getState()
          .pushError(errorCopy.failed(action), { detail: (err as Error).message });
      }
    } finally {
      setBusy(false);
    }
  }

  const label = (action: BulkAction): string => ACTION_LABEL[action];
  return (
    <div className="cq-bulk" data-testid="cq-bulk" role="toolbar" aria-label="Bulk actions">
      <span className="cq-bulk-count" data-testid="cq-bulk-count">
        {changedTo === null
          ? `${count.toLocaleString('en-GB')} selected`
          : `The list changed: ${count.toLocaleString('en-GB')} now selected`}
      </span>
      {selection.mode === 'ids' && total !== null && total > count ? (
        <button
          type="button"
          className="cq-link"
          data-testid="cq-select-all"
          onClick={() => onChange(selectAll(total))}
        >
          Select all {total.toLocaleString('en-GB')}
        </button>
      ) : null}
      {actions.map((action) => (
        <button
          key={action}
          type="button"
          className={`cq-bulk-action${action === 'delete' ? ' danger' : ''}`}
          data-testid={`cq-bulk-${action}`}
          disabled={busy || count === 0}
          onClick={() => void run(action, selection)}
        >
          {changedTo === null ? label(action) : `${label(action)} ${count.toLocaleString('en-GB')}`}
        </button>
      ))}
      <button
        type="button"
        className="cq-link"
        data-testid="cq-bulk-clear"
        onClick={() => {
          setChangedTo(null);
          onChange(NO_SELECTION);
        }}
      >
        Clear
      </button>
    </div>
  );
}
