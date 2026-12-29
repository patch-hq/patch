// Settings → Server → Move: a move under way or finished, as the server's record says it.

import type { JSX } from 'react';
import { Check, X } from 'lucide-react';
import {
  SERVER_MOVE_OLD_COPY,
  SERVER_MOVE_STEP_LABEL,
  serverMoveCopyFraction,
  serverMoveFigure,
  serverMoveTitle,
} from '@patch/client';
import { errorCopy, type ServerMoveRecord } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { Group } from '../ui.js';

/** A move step that fails says so where it was pressed. */
const said = (call: Promise<unknown>): Promise<void> =>
  call.then(
    () => undefined,
    (e: unknown) =>
      useUiStore.getState().pushError(errorCopy.failed('update'), { detail: e as Error }),
  );

export function MoveProgress({ move }: { move: ServerMoveRecord }): JSX.Element {
  const fraction = serverMoveCopyFraction(move);
  const over = move.state !== 'running';
  return (
    <div data-testid="settings-server-move">
      <h2 className="set-label">{serverMoveTitle(move)}</h2>
      <Group testid="move-progress">
        {move.state === 'running' ? (
          <div className="srv-state" data-testid="move-unavailable">
            Chats are unavailable until this finishes
          </div>
        ) : null}
        {move.state === 'done' ? (
          <div className="srv-state" data-testid="move-old-copy">
            {SERVER_MOVE_OLD_COPY}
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
              <span>{SERVER_MOVE_STEP_LABEL[step]}</span>
              <span className="n">{serverMoveFigure(step, move)}</span>
            </li>
          ))}
        </ul>
        {fraction !== null ? (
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
