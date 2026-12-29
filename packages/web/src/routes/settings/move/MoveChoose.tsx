// Settings → Server → Move: where to move the server to.

import { usePresenceStore } from '@patch/client';
import type { JSX } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatBytes, type ServerMovePreflight } from '@patch/wire';
import { ApiError, api } from '../../../api/rest.js';
import { CommandBox, joinProblem } from '../../../components/AddMachine.js';
import { useQueryView } from '../../../lib/useQueryView.js';
import { Group, LoadNote } from '../ui.js';

const NEW_DEVICE = 'new';

function refusal(err: unknown): string {
  const body = err instanceof ApiError ? (err.body as { message?: unknown } | null) : null;
  return typeof body?.message === 'string' ? body.message : (err as Error).message;
}

function Pick({
  title,
  sub,
  checked,
  disabled = false,
  testid,
  onPick,
}: {
  title: string;
  sub?: string | undefined;
  checked: boolean;
  disabled?: boolean;
  testid: string;
  onPick: () => void;
}): JSX.Element {
  return (
    <label
      className={`srv-pick${checked ? ' on' : ''}${disabled ? ' off' : ''}`}
      data-testid={testid}
    >
      <input
        type="radio"
        name="move-target"
        checked={checked}
        disabled={disabled}
        onChange={onPick}
      />
      <span>
        <span className="t">{title}</span>
        {sub ? <span className="s">{sub}</span> : null}
      </span>
    </label>
  );
}

/** The join command for a machine that is not a host yet; calls back once a host the account did not have at the start reports in. */
function NewDevice({ onArrived }: { onArrived: (hostId: string) => void }): JSX.Element {
  const start = useQuery({
    queryKey: ['move-join-start'],
    queryFn: () => api.hostJoinStart(),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const load = useQueryView(start, ['move-join-start']);
  const known = useRef(new Set(Object.keys(usePresenceStore.getState().hosts)));
  const arrived = usePresenceStore((s) =>
    Object.values(s.hosts).find((h) => !known.current.has(h.hostId) && h.online && h.host !== null),
  );
  const arrivedId = arrived?.hostId;
  useEffect(() => {
    if (arrivedId !== undefined) onArrived(arrivedId);
  }, [arrivedId, onArrived]);
  return (
    <Group testid="move-new-device">
      <div className="srv-block">
        {start.data ? (
          <>
            <span className="set-row-title">Run this on it</span>
            <CommandBox command={start.data.command} />
            <span className="set-sub">Works once, for 15 minutes</span>
            <span className="srv-wait" data-testid="move-waiting">
              <span className="srv-spin" />
              Waiting for it to connect
            </span>
          </>
        ) : (
          <LoadNote
            view={load.view}
            failed={start.error ? joinProblem(start.error) : ''}
            onRetry={load.retry}
          />
        )}
      </div>
    </Group>
  );
}

function Choices({
  preflight,
  onClose,
}: {
  preflight: ServerMovePreflight;
  onClose: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const onArrived = useCallback(
    (hostId: string): void => {
      void qc.invalidateQueries({ queryKey: ['server-move-preflight'] });
      setPicked(hostId);
    },
    [qc],
  );
  const target = preflight.targets.find((t) => t.hostId === picked);
  const large = preflight.dataBytes >= preflight.largeCopyBytes;
  const move = useMutation({
    mutationFn: (hostId: string) => api.serverMoveStart(hostId, large),
    onSuccess: onClose,
  });
  return (
    <>
      <Group label="Move it to" testid="move-targets">
        {preflight.targets.map((t) => {
          return (
            <Pick
              key={t.hostId}
              title={t.name}
              sub={t.current ? 'Current server' : t.eligible ? undefined : t.reason}
              checked={picked === t.hostId}
              disabled={t.current === true || !t.eligible}
              testid={`move-target-${t.hostId}`}
              onPick={() => setPicked(t.hostId)}
            />
          );
        })}
        <Pick
          title="Another device"
          checked={picked === NEW_DEVICE}
          testid="move-target-new"
          onPick={() => setPicked(NEW_DEVICE)}
        />
      </Group>
      {picked === NEW_DEVICE ? <NewDevice onArrived={onArrived} /> : null}
      {large ? (
        <p className="set-sub" data-testid="move-size">
          The data folder is {formatBytes(preflight.dataBytes)}. Copying it can take a long time.
        </p>
      ) : null}
      {move.error ? (
        <p className="set-error" role="alert" data-testid="move-error">
          {refusal(move.error)}
        </p>
      ) : null}
      <div className="srv-actions">
        <button type="button" className="btn btn-ghost" data-testid="move-close" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="move-start"
          disabled={target === undefined || !target.eligible || move.isPending}
          onClick={() => target && move.mutate(target.hostId)}
        >
          Move server
        </button>
      </div>
    </>
  );
}

export function MoveChoose({ onClose }: { onClose: () => void }): JSX.Element {
  const read = useQuery({
    queryKey: ['server-move-preflight'],
    queryFn: () => api.serverMovePreflight(),
    retry: false,
    gcTime: 0,
  });
  const { data, error } = read;
  const load = useQueryView(read, ['server-move-preflight']);
  return (
    <div data-testid="settings-server-move">
      <h2 className="set-label">Move server</h2>
      {data === undefined ? (
        <LoadNote view={load.view} failed={error ? refusal(error) : ''} onRetry={load.retry} />
      ) : !data.eligible ? (
        <>
          <p className="set-error" role="alert" data-testid="move-ineligible">
            {data.reason}
          </p>
          <div className="srv-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="move-close"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </>
      ) : (
        <Choices preflight={data} onClose={onClose} />
      )}
    </div>
  );
}
