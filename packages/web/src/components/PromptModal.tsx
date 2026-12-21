// PromptModal — the app's own text prompt, replacing `window.prompt()`.
//
// Electron does not implement `window.prompt`: it THROWS `prompt() is not
// supported.` (verified against a real Electron renderer). So every Settings button
// that used it did nothing at all in the desktop app — the exception escaped the
// click handler with no error shown. That's why "Connect does nothing".
//
// Mirrors ConfirmModal, which exists for the same family of reason.

import { useEffect, useRef, useState, type JSX } from 'react';
import { useUiStore } from '../stores/uiStore.js';
import { Modal } from './Modal.js';

export function PromptModal(): JSX.Element | null {
  const dialog = useUiStore((s) => s.promptDialog);
  const resolvePrompt = useUiStore((s) => s.resolvePrompt);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset + focus per dialog, keyed on id so a second prompt doesn't inherit the
  // first one's text.
  useEffect(() => {
    if (!dialog) return;
    setValue(dialog.initialValue);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [dialog?.id, dialog]);

  if (!dialog) return null;

  return (
    <Modal
      testId="prompt-modal"
      label={dialog.title}
      className="modal-card confirm-modal"
      onClose={() => resolvePrompt(null)}
      onSubmit={() => resolvePrompt(value)}
    >
      <h2 className="modal-title">{dialog.title}</h2>
      {dialog.message !== '' && <p className="modal-message">{dialog.message}</p>}
      <input
        ref={inputRef}
        className="prompt-modal-input"
        data-testid="prompt-input"
        type="text"
        value={value}
        placeholder={dialog.placeholder}
        autoFocus
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-lg"
          data-testid="prompt-cancel"
          onClick={() => resolvePrompt(null)}
        >
          {dialog.cancelLabel}
        </button>
        <button
          type="button"
          className="btn btn-lg btn-primary"
          data-testid="prompt-ok"
          onClick={() => resolvePrompt(value)}
        >
          {dialog.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
