// ErrorToasts — the toast stack (spec/14 § Toasts). NO FALLBACK: any failed
// REST/WS path pushes here, so the user sees what went wrong. Each toast is a
// level icon, a bold title, an optional wrapped detail, an optional action and
// a × to dismiss. An error stays until it is dismissed; an info or ok toast
// leaves by itself after a few seconds, and waits while it is hovered or has
// focus. A success has no ×. Up to three show at once; older ones wait behind.

import { useState, type JSX } from 'react';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { TOAST_STACK_MAX, toastAction, useToastClock } from '@patch/client';
import { useUiStore, type ErrorToast } from '../stores/uiStore.js';
import { CloseIcon } from './icons.js';

const ICON = { error: CircleAlert, info: Info, ok: CircleCheck } as const;

export function ErrorToasts(): JSX.Element | null {
  const errors = useUiStore((s) => s.errors);
  if (errors.length === 0) return null;
  return (
    <div className="toasts" data-testid="error-toasts">
      {errors.slice(-TOAST_STACK_MAX).map((e) => (
        <Toast key={e.id} toast={e} />
      ))}
    </div>
  );
}

function Toast({ toast: e }: { toast: ErrorToast }): JSX.Element {
  const dismiss = useUiStore((s) => s.dismissError);
  const { hold } = useToastClock(e, dismiss);
  const [open, setOpen] = useState(false);

  const Icon = ICON[e.level];
  const act = toastAction(e);
  const action = act ? (
    <button
      type="button"
      className="t-act"
      data-testid="error-toast-action"
      onClick={() => {
        act.run();
        dismiss(e.id);
      }}
    >
      {act.label}
    </button>
  ) : null;
  return (
    <div
      className={`toast toast-${e.level}`}
      data-testid="toast"
      data-level={e.level}
      role={e.level === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => hold(true)}
      onMouseLeave={() => hold(false)}
      onFocus={() => hold(true)}
      onBlur={() => hold(false)}
    >
      <span className="t-icon">
        <Icon size={18} aria-hidden="true" />
      </span>
      <div className="t-body">
        <b className="t-title">{e.message}</b>
        {e.detail === null ? null : (
          <span
            className="t-detail"
            data-testid="toast-detail"
            data-open={open}
            title={e.detail}
            onClick={() => setOpen((o) => !o)}
          >
            {e.detail}
          </span>
        )}
        {/* With a detail, the action sits under it so the reason gets the width. */}
        {e.detail !== null ? action : null}
      </div>
      {e.detail === null ? action : null}
      {e.level === 'ok' ? null : (
        <button
          type="button"
          className="icon-btn t-x"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => dismiss(e.id)}
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}
