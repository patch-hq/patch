// Settings → Chats → Cleanup → "Session history stored": how much provider session data a host keeps for its
// chats, and "Clear…" to remove it by scope (spec/02 § Session history). One row per online host.

import {
  hostNameOf,
  scopeBytes,
  SESSION_HISTORY_SCOPES,
  sessionHistoryResultText,
  sessionHistorySub,
  useSessionHistory,
  usePresenceStore,
} from '@patch/client';
import { formatBytes, type SessionHistoryCleared, type SessionHistoryScope } from '@patch/wire';
import { useState, type JSX } from 'react';
import { api } from '../../api/rest.js';
import { Modal } from '../../components/Modal.js';
import { sortHosts } from './hostScope.js';
import { Note, Row } from './ui.js';

/** The title every host's row shares; with more than one host it names which. */
const TITLE = 'Session history stored';

function ClearDialog({
  hostId,
  sizes,
  clear,
  onClose,
}: {
  hostId: string;
  sizes: Parameters<typeof scopeBytes>[0];
  clear: (scope: SessionHistoryScope) => Promise<SessionHistoryCleared>;
  onClose: () => void;
}): JSX.Element {
  const [scope, setScope] = useState<SessionHistoryScope>('archived');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<SessionHistoryCleared | null>(null);
  const run = (): void => {
    setBusy(true);
    setError(null);
    clear(scope).then(
      (r) => {
        setDone(r);
        setBusy(false);
      },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };
  if (done) {
    const text = sessionHistoryResultText(done);
    return (
      <Modal
        testId="session-history-done"
        label="Session history cleared"
        className="modal-card confirm-modal"
        onClose={onClose}
        onSubmit={onClose}
      >
        <h2 className="modal-title">Session history cleared</h2>
        <p className="modal-message">
          {text.freed}
          {text.skipped ? ` ${text.skipped}` : ''}
        </p>
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-lg btn-primary"
            data-testid="session-history-done-ok"
            autoFocus
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      testId={`session-history-dialog-${hostId}`}
      label="Clear session history"
      className="modal-card confirm-modal"
      onClose={busy ? null : onClose}
    >
      <h2 className="modal-title">Clear session history</h2>
      <p className="modal-message">
        Chats stay readable but can't be continued with the provider's full memory. This can't be
        undone.
      </p>
      <div className="fs-choices" role="radiogroup" aria-label="Which chats">
        {SESSION_HISTORY_SCOPES.map((s) => (
          <label
            key={s.scope}
            className={`fs-choice${scope === s.scope ? ' checked' : ''}`}
            data-testid={`session-history-scope-${s.scope}`}
          >
            <input
              type="radio"
              name={`session-history-scope-${hostId}`}
              checked={scope === s.scope}
              disabled={busy}
              onChange={() => setScope(s.scope)}
            />
            <span>
              <span className="fs-choice-title">{s.label}</span>
              <span className="fs-hint">{formatBytes(scopeBytes(sizes, s.scope))}</span>
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <p className="modal-message" role="alert" data-testid="session-history-error">
          {error}
        </p>
      ) : null}
      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-lg"
          data-testid="session-history-cancel"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-lg btn-danger"
          data-testid="session-history-confirm"
          disabled={busy}
          onClick={run}
        >
          {busy ? 'Clearing…' : `Clear ${formatBytes(scopeBytes(sizes, scope))}`}
        </button>
      </div>
    </Modal>
  );
}

function HostSessionHistory({
  hostId,
  hostName,
}: {
  hostId: string;
  hostName: string | undefined;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const state = useSessionHistory(
    () => api.sessionHistorySizes(hostId),
    (scope) => api.clearSessionHistory(hostId, scope),
  );
  const { sizes, error, loading } = state;
  const title = hostName === undefined ? TITLE : `${TITLE} · ${hostName}`;
  const sub =
    sizes !== undefined
      ? sessionHistorySub(sizes, hostName)
      : error !== null
        ? `Could not read it: ${error}`
        : 'Checking…';
  return (
    <Row title={title} sub={sub} testid={`session-history-${hostId}`}>
      {error !== null && sizes === undefined ? (
        <button type="button" className="btn" onClick={state.reload} disabled={loading}>
          Retry
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-ghost btn-danger"
          data-testid={`session-history-clear-${hostId}`}
          disabled={sizes === undefined}
          onClick={() => setOpen(true)}
        >
          Clear…
        </button>
      )}
      {open && sizes !== undefined ? (
        <ClearDialog
          hostId={hostId}
          sizes={sizes}
          clear={state.clear}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Row>
  );
}

/** One row per online host, named only when there is more than one. */
export function SessionHistoryRow(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const all = Object.values(hosts);
  const online = sortHosts(all.filter((h) => h.online));
  if (online.length === 0) {
    return (
      <Note testid="session-history-no-host">
        Session history is read from a host, and none is online.
      </Note>
    );
  }
  return (
    <>
      {online.map((h) => (
        <HostSessionHistory
          key={h.hostId}
          hostId={h.hostId}
          hostName={all.length > 1 ? (hostNameOf(h) ?? undefined) : undefined}
        />
      ))}
    </>
  );
}
