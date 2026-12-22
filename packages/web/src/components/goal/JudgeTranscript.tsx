import type { JSX } from 'react';
import { Modal } from '../Modal.js';
import { DelegateTranscript } from '../DelegateTranscript.js';

/** A goal's judge chat, read-only. Like any subagent it is not a chat of its own, so it is read through the chat it judges. */
export function JudgeTranscript({
  chatId,
  judgeChatId,
  onClose,
}: {
  chatId: string;
  judgeChatId: string;
  onClose: () => void;
}): JSX.Element {
  return (
    <Modal
      testId="goal-judge-modal"
      label="Judge"
      className="modal-card goal-judge-modal"
      onClose={onClose}
    >
      <h2 className="modal-title">Judge</h2>
      <DelegateTranscript parentId={chatId} delegateId={judgeChatId} />
      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-lg"
          data-testid="goal-judge-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </Modal>
  );
}
