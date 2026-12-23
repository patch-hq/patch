// TaskBar — the chat's task list, a card shown inline above the composer,
// always open (spec/02 § Task list, spec/14 § Main chat panel). The list is the
// agent's own Claude Code TodoWrite list, mirrored onto chat state by the host;
// here it is also editable, because it is what the host fires the next turn
// from. The title row carries progress; every item's status, text and
// existence is the user's to change.
//
// Queueing: the add row writes into a local DRAFT, not the list. The agent is
// only told about (and the host only fires from) the list, so the user can type
// "x", "y", "z" and the agent looks once, when they press Done.
//
// Every edit sends the WHOLE list and is optimistic, reverting + surfacing a
// toast on failure (NO FALLBACK), matching the goal bar's pattern.

import type { JSX, KeyboardEvent } from 'react';
import { Circle, CircleCheck, LoaderCircle, Paperclip, Plus, X } from 'lucide-react';
import type { TodoItem } from '@patch/wire';
import { type ChatRow, useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { useTaskDraftStore } from '../stores/taskDraftStore.js';
import { api } from '../api/rest.js';
import { InlineEditText } from './InlineEditText.js';
import { errorCopy } from '@patch/wire';
import { ServerFile } from './ServerFile.js';

/** pending → in progress → done → pending, so one control covers the lifecycle. */
const NEXT_STATUS: Record<TodoItem['status'], TodoItem['status']> = {
  pending: 'in_progress',
  in_progress: 'completed',
  completed: 'pending',
};

const STATUS_LABEL: Record<TodoItem['status'], string> = {
  pending: 'pending',
  in_progress: 'in progress',
  completed: 'done',
};

function StatusIcon({ status }: { status: TodoItem['status'] }): JSX.Element {
  if (status === 'completed') return <CircleCheck size={16} aria-hidden />;
  if (status === 'in_progress') return <LoaderCircle className="task-spin" size={16} aria-hidden />;
  return <Circle className="task-pending-icon" size={16} aria-hidden />;
}

export function TaskBar({ row }: { row: ChatRow }): JSX.Element | null {
  const patchRow = useChatStore((s) => s.patchRow);
  const pushError = useUiStore((s) => s.pushError);
  const saved = useTaskDraftStore((s) => s.drafts[row.chatId]);
  const saveDraft = useTaskDraftStore((s) => s.set);
  const newTask = saved?.typed ?? '';
  const draft = saved?.queued ?? [];
  const setNewTask = (typed: string): void => saveDraft(row.chatId, { queued: draft, typed });
  const setDraft = (queued: string[]): void => saveDraft(row.chatId, { queued, typed: newTask });
  // A chat with no list shows no bar at all (spec/14): "Add tasks" lives in the
  // header's ⋯ menu, which summons the card here with its add row open.
  const summoned = useUiStore((s) => s.taskAddChatId === row.chatId);
  const setTaskAddChatId = useUiStore((s) => s.setTaskAddChatId);

  const todos = row.todos;

  const done = todos.filter((t) => t.status === 'completed').length;

  async function commit(next: TodoItem[]): Promise<void> {
    const prev = todos;
    patchRow(row.chatId, { todos: next });
    try {
      await api.setTodos(row.chatId, next);
    } catch (err) {
      patchRow(row.chatId, { todos: prev });
      pushError(errorCopy.failed('update tasks'), { detail: err as Error });
    }
  }

  function cycle(index: number): void {
    const item = todos[index];
    if (!item) return;
    void commit(
      todos.map((t, i) => (i === index ? { ...t, status: NEXT_STATUS[item.status] } : t)),
    );
  }

  function rename(index: number, text: string): void {
    void commit(todos.map((t, i) => (i === index ? { ...t, text } : t)));
  }

  function remove(index: number): void {
    void commit(todos.filter((_, i) => i !== index));
  }

  function onNewTaskKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = newTask.trim();
    if (text === '') return;
    saveDraft(row.chatId, { queued: [...draft, text], typed: '' });
  }

  /** Hand the queued tasks to the agent: append them to the list in one write. */
  function release(): void {
    const typed = newTask.trim();
    const queued = typed === '' ? draft : [...draft, typed];
    if (queued.length === 0) return;
    saveDraft(row.chatId, { queued: [], typed: '' });
    void commit([...todos, ...queued.map((text) => ({ text, status: 'pending' as const }))]);
  }

  if (todos.length === 0 && !summoned && saved === undefined) return null;

  return (
    <div className="task-bar" data-testid="task-bar">
      <div className="task-bar-summary" data-testid="task-bar-summary">
        <span className="task-bar-head" data-testid="task-bar-head">
          {todos.length === 0 ? 'Add tasks' : 'Tasks'}
        </span>
        {draft.length > 0 ? (
          <span className="task-bar-count" data-testid="task-bar-queued">
            {draft.length} queued
          </span>
        ) : null}
        {todos.length > 0 ? (
          <span className="task-bar-count" data-testid="task-bar-count">
            {done}/{todos.length}
          </span>
        ) : (
          <button
            type="button"
            className="task-delete-btn"
            data-testid="task-bar-close"
            aria-label="Close task list"
            title="Close task list"
            onClick={() => {
              saveDraft(row.chatId, { queued: [], typed: '' });
              setTaskAddChatId(null);
            }}
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
      <ul className="task-bar-list" data-testid="task-bar-list">
        {todos.map((t, i) => (
          <li
            className={`task-row task-row-${t.status}`}
            data-testid="task-row"
            key={`${i}-${t.text}`}
          >
            <button
              type="button"
              className="task-status-btn"
              data-testid="task-status-btn"
              aria-label={`Task ${STATUS_LABEL[t.status]}, mark ${STATUS_LABEL[NEXT_STATUS[t.status]]}`}
              title={STATUS_LABEL[t.status]}
              onClick={() => cycle(i)}
            >
              <StatusIcon status={t.status} />
            </button>
            <InlineEditText
              className="task-text"
              testId="task-text"
              editLabel="Edit task"
              value={t.text}
              onCommit={(text) => rename(i, text)}
            />
            {t.attachments && t.attachments.length > 0 ? (
              <span className="task-attachments" data-testid="task-attachments">
                {t.attachments.map((a) => (
                  <ServerFile
                    key={a.id}
                    address={`/api/chats/${encodeURIComponent(row.chatId)}/attachment/${encodeURIComponent(a.id)}`}
                  >
                    {(href) => (
                      <a
                        className="task-attachment"
                        data-testid="task-attachment"
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Paperclip size={12} aria-hidden />
                        {a.name}
                      </a>
                    )}
                  </ServerFile>
                ))}
              </span>
            ) : null}
            <button
              type="button"
              className="task-delete-btn"
              data-testid="task-delete-btn"
              aria-label="Delete task"
              title="Delete task"
              onClick={() => remove(i)}
            >
              <X size={14} aria-hidden />
            </button>
          </li>
        ))}
        {draft.map((text, i) => (
          <li
            className="task-row task-row-draft"
            data-testid="task-draft-row"
            key={`draft-${i}-${text}`}
          >
            <span className="task-status-btn task-add-icon" aria-hidden>
              <Circle size={14} />
            </span>
            <span className="task-text">{text}</span>
            <button
              type="button"
              className="task-delete-btn"
              data-testid="task-draft-delete-btn"
              aria-label="Remove queued task"
              title="Remove queued task"
              onClick={() => setDraft(draft.filter((_, j) => j !== i))}
            >
              <X size={14} aria-hidden />
            </button>
          </li>
        ))}
        <li className="task-row task-row-add">
          <span className="task-status-btn task-add-icon" aria-hidden>
            <Plus size={14} />
          </span>
          <input
            className="task-text task-add-input"
            data-testid="task-add-input"
            aria-label="Add task"
            placeholder="Add task"
            value={newTask}
            onChange={(e) => setNewTask(e.target.value)}
            onKeyDown={onNewTaskKeyDown}
          />
          {draft.length > 0 || newTask.trim() !== '' ? (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="task-draft-done"
              onClick={release}
            >
              Done
            </button>
          ) : null}
        </li>
      </ul>
    </div>
  );
}
