// ConfirmModal — the app's own confirmation dialog, replacing the OS-native
// `window.confirm()` (patch todo: "Use a custom modal for delete + all other
// modals. Not Mac native."). Driven by `uiStore.confirm()`, which opens this
// and resolves to the user's choice. Escape or a backdrop click cancels.

import type { JSX } from 'react';
import { useUiStore } from '../stores/uiStore.js';
import { Modal } from './Modal.js';

export function ConfirmModal(): JSX.Element | null {
  const dialog = useUiStore((s) => s.confirmDialog);
  const resolveConfirm = useUiStore((s) => s.resolveConfirm);

  if (!dialog) return null;

  return (
    <Modal
      testId="confirm-modal"
      label={dialog.title}
      className="modal-card confirm-modal"
      onClose={() => resolveConfirm(false)}
      {...(dialog.startOn === 'confirm' ? { onSubmit: () => resolveConfirm(true) } : {})}
    >
      <h2 className="modal-title">{dialog.title}</h2>
      <p className="modal-message">{dialog.message}</p>
      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-lg"
          data-testid="confirm-cancel"
          autoFocus={dialog.startOn === 'cancel'}
          onClick={() => resolveConfirm(false)}
        >
          {dialog.cancelLabel}
        </button>
        <button
          type="button"
          className={`btn btn-lg ${dialog.danger ? 'btn-danger' : 'btn-primary'}`}
          data-testid="confirm-ok"
          autoFocus={dialog.startOn === 'confirm'}
          onClick={() => resolveConfirm(true)}
        >
          {dialog.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
