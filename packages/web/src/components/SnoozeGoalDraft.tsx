// SnoozeGoalDraft — "Snooze until complete" on a chat with no goal (spec/04 § Snooze).
// The goal is what brings the chat back, so the host drafts one from the conversation and it is
// offered here to accept or edit. Nothing is set until the user chooses "Set goal and snooze".

import { useEffect, useState, type JSX } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorCopy } from '@patch/wire';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { applySnooze } from '../lib/snoozeApply.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';
import { GoalEditor, type GoalDraft } from './GoalEditor.js';
import { ModalOverlay } from './ModalOverlay.js';

export function SnoozeGoalDraft(): JSX.Element | null {
  const target = useUiStore((s) => s.goalDraftSnooze);
  return target === null ? null : <DraftBody chatId={target.chatId} />;
}

function DraftBody({ chatId }: { chatId: string }): JSX.Element | null {
  const close = useUiStore((s) => s.closeGoalDraftSnooze);
  const pushError = useUiStore((s) => s.pushError);
  const navigate = useNavigate();
  const [draft, setDraft] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .draftGoal(chatId)
      .then((r) => {
        if (live) setDraft(r.goal);
      })
      .catch((err: Error) => {
        if (!live) return;
        pushError(errorCopy.failed('draft goal'), { detail: err.message });
        close();
      });
    return () => {
      live = false;
    };
  }, [chatId, close, pushError]);

  function saveAndSnooze(d: GoalDraft): void {
    const store = useChatStore.getState();
    const row = store.chats[chatId];
    if (!row) return;
    store.setGoal(chatId, d.goal, d.plan);
    const send =
      Object.keys(d.plan).length === 0
        ? api.setGoal(chatId, d.goal)
        : api.setGoal(chatId, d.goal, d.plan);
    // Snooze only once the host has the goal: "until complete" waits on it.
    void send
      .then(() =>
        applySnooze({
          targets: [useChatStore.getState().chats[chatId] ?? row],
          until: SNOOZE_UNTIL_COMPLETE,
          name: stripMarkdown(deriveChatTitle(row.name ?? null)),
          isProject: false,
          navigate,
        }),
      )
      .catch((err: Error) => {
        useChatStore.getState().setGoal(chatId, null);
        pushError(errorCopy.failed('set goal'), { detail: err.message });
      });
  }

  if (draft === null) {
    return (
      <ModalOverlay testId="goal-draft-overlay">
        <div className="modal-backdrop" onClick={close} />
        <div
          className="modal-card goal-edit-modal"
          data-testid="goal-draft-loading"
          role="dialog"
          aria-modal="true"
          aria-label="Drafting a goal"
        >
          <p>Drafting a goal from this chat…</p>
          <div className="modal-actions">
            <button
              type="button"
              className="modal-btn"
              data-testid="goal-draft-cancel"
              onClick={close}
            >
              Cancel
            </button>
          </div>
        </div>
      </ModalOverlay>
    );
  }
  return (
    <GoalEditor
      goal={null}
      initialText={draft}
      plan={{ then: [], remindEvery: null, checkInEvery: null }}
      onSave={(d) => {
        useChatStore.getState().setGoal(chatId, d.goal, d.plan);
        void api.setGoal(chatId, d.goal, d.plan).catch((err: Error) => {
          useChatStore.getState().setGoal(chatId, null);
          pushError(errorCopy.failed('set goal'), { detail: err.message });
        });
      }}
      onSaveAndSnooze={saveAndSnooze}
      onClose={close}
    />
  );
}
