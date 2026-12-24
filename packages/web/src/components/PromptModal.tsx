// PromptModal — the app's own text prompt, replacing `window.prompt()`.
//
// Electron does not implement `window.prompt`: it THROWS `prompt() is not
// supported.` (verified against a real Electron renderer). So every Settings button
// that used it did nothing at all in the desktop app — the exception escaped the
// click handler with no error shown. That's why "Connect does nothing".
//
// Mirrors ConfirmModal, which exists for the same family of reason.

import { useLayoutEffect, useRef, useState, type JSX } from 'react';
import { useUiStore, type PromptDialog } from '../stores/uiStore.js';
import { Modal } from './Modal.js';

export function PromptModal(): JSX.Element | null {
  const dialog = useUiStore((s) => s.promptDialog);
  // Keyed, so a second prompt starts from its own text and not the first one's.
  return dialog ? <PromptCard key={dialog.id} dialog={dialog} /> : null;
}

function PromptCard({ dialog }: { dialog: PromptDialog }): JSX.Element {
  const resolvePrompt = useUiStore((s) => s.resolvePrompt);
  const [value, setValue] = useState(dialog.initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  // Before the box is painted: typing the moment it shows replaces the text.
  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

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
        className="field"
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
