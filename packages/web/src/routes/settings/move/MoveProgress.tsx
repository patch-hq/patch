// Settings → Server → Move: a move under way or finished, as the server's record says it.

import type { JSX } from 'react';
import { Check, X } from 'lucide-react';
import { errorCopy, formatBytes, type ServerMoveRecord, type ServerMoveStep } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { Group } from '../ui.js';

const LABEL: Record<ServerMoveStep, string> = {
  install: 'Install the server',
  stop: 'Stop the server',
  copy: 'Copy the data folder',
  start: 'Start it',
  reconnect: 'Reconnect hosts and devices',
};

function figure(step: ServerMoveStep, move: ServerMoveRecord): string {
  if (step === 'copy' && move.copy) {
    return `${formatBytes(move.copy.bytesDone)} of ${formatBytes(move.copy.bytes)}`;
  }
  if (step === 'reconnect' && move.hosts) {
    return `${move.hosts.reconnected} of ${move.hosts.expected}`;
  }
  return '';
}

const TITLE: Record<ServerMoveRecord['state'], (name: string) => string> = {
  running: (name) => `Moving to ${name}`,
  done: () => 'Server moved',
  failed: () => 'Move failed',
  cancelled: () => 'Move cancelled',
};

/** A move step that fails says so where it was pressed. */
const said = (call: Promise<unknown>): Promise<void> =>
  call.then(
    () => undefined,
    (e: unknown) =>
      useUiStore.getState().pushError(errorCopy.failed('update'), { detail: e as Error }),
  );

export function MoveProgress({ move }: { move: ServerMoveRecord }): JSX.Element {
  const active = move.steps.find((s) => s.step === 'copy')?.status === 'active';
  const fraction = move.copy && move.copy.bytes > 0 ? move.copy.bytesDone / move.copy.bytes : 0;
  const over = move.state !== 'running';
  return (
    <div data-testid="settings-server-move">
      <h2 className="set-label">{TITLE[move.state](move.targetName)}</h2>
      <Group testid="move-progress">
        {move.state === 'running' ? (
          <div className="srv-state" data-testid="move-unavailable">
            Chats are unavailable until this finishes
          </div>
        ) : null}
        {move.state === 'done' ? (
          <div className="srv-state" data-testid="move-old-copy">
            The old computer still has a copy of this server’s data and keys. Delete its data folder
            once you no longer need it.
          </div>
        ) : null}
        {move.reason && (move.state === 'failed' || move.state === 'cancelled') ? (
          <div className="srv-state" role="alert" data-testid="move-reason">
            {move.reason}
          </div>
        ) : null}
        <ul className="srv-steps" data-testid="move-steps">
          {move.steps.map(({ step, status }) => (
            <li
              key={step}
              className={status}
              data-testid={`move-step-${step}`}
              data-status={status}
            >
              {status === 'done' ? (
                <span className="srv-tick">
                  <Check size={11} strokeWidth={3} />
                </span>
              ) : status === 'failed' ? (
                <span className="srv-tick failed">
                  <X size={11} strokeWidth={3} />
                </span>
              ) : status === 'active' ? (
                <span className="srv-spin" />
              ) : (
                <span className="srv-pend" />
              )}
              <span>{LABEL[step]}</span>
              <span className="n">{figure(step, move)}</span>
            </li>
          ))}
        </ul>
        {active ? (
          <div
            className="srv-bar"
            role="progressbar"
            aria-valuenow={Math.round(fraction * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            data-testid="move-bar"
          >
            <span style={{ width: `${fraction * 100}%` }} />
          </div>
        ) : null}
      </Group>
      <div className="srv-actions">
        {move.state === 'running' && move.cancellable ? (
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="move-cancel"
            onClick={() => void said(api.serverMoveCancel())}
          >
            Cancel
          </button>
        ) : null}
        {over ? (
          <button
            type="button"
            className="btn btn-primary"
            data-testid="move-done"
            onClick={() => void said(api.serverMoveConfirm())}
          >
            {move.state === 'done' ? 'Done' : 'Close'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
