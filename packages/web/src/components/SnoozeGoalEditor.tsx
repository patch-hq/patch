// SnoozeGoalEditor — the goal editor opened from the Snooze sheet's "Set a goal…" (spec/04 § Snooze).
// A goal is what holds an "until complete" snooze on a chat with nothing running, so this sets it
// and then snoozes on it. Nothing is set until the person saves; "Draft from chat" only fills the text.

import type { JSX } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorCopy, SNOOZE_UNTIL_COMPLETE } from '@patch/wire';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { applySnooze } from '../lib/snoozeApply.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import { GoalEditor, type GoalDraft } from './GoalEditor.js';

export function SnoozeGoalEditor(): JSX.Element | null {
  const target = useUiStore((s) => s.snoozeGoalEditor);
  return target === null ? null : <EditorBody chatId={target.chatId} />;
}

function EditorBody({ chatId }: { chatId: string }): JSX.Element | null {
  const close = useUiStore((s) => s.closeSnoozeGoalEditor);
  const pushError = useUiStore((s) => s.pushError);
  const navigate = useNavigate();

  function send(d: GoalDraft): Promise<unknown> {
    useChatStore.getState().setGoal(chatId, d.goal, d.plan);
    return Object.keys(d.plan).length === 0
      ? api.setGoal(chatId, d.goal)
      : api.setGoal(chatId, d.goal, d.plan);
  }
  function fail(err: Error): void {
    useChatStore.getState().setGoal(chatId, null);
    pushError(errorCopy.failed('set goal'), { detail: err.message });
  }

  const row = useChatStore.getState().chats[chatId];
  if (!row) return null;
  return (
    <GoalEditor
      goal={null}
      chatId={chatId}
      plan={{ then: [], remindEvery: null, checkInEvery: null }}
      onSave={(d) => void send(d).catch(fail)}
      onSaveAndSnooze={(d) =>
        // Snooze only once the host has the goal: "until complete" waits on it.
        void send(d)
          .then(() =>
            applySnooze({
              targets: [useChatStore.getState().chats[chatId] ?? row],
              until: SNOOZE_UNTIL_COMPLETE,
              name: stripMarkdown(deriveChatTitle(row.name ?? null)),
              isProject: false,
              navigate,
            }),
          )
          .catch(fail)
      }
      onClose={close}
    />
  );
}
