// What a person has typed into a chat's goal and not sent yet (spec/14 § Goal). The edit reaches the agent
// when the goal is closed, so it never starts on a half-typed line; until then it is kept on this device,
// per chat, and carried onto the goal as that changes underneath it.

import { useMemo, useState } from 'react';
import {
  goalInput,
  goalLines,
  goalWithStep,
  rebaseLines,
  sameLines,
  type GoalLine,
  type GoalLines,
  type GoalSetView,
} from '@patch/wire';
import { foldChats } from '../changes/fold.js';
import { changeNow, submitChange } from '../changes/submit.js';
import { chatRemoved, useChatStore } from '../chat/store.js';
import { outbox } from '../delivery/outbox.js';
import { platform, whenConfigured } from '../platform.js';
import { draftRefused, sendRefused, storageWorked } from '../lib/storageRefused.js';
import { createAccountStore } from '../stores/accountStore.js';

const PREFIX = 'patch.goalDraft:';

interface GoalDraft {
  /** The goal the edit was made on. */
  base: GoalLines;
  lines: GoalLines;
}

export const useGoalDraftStore = createAccountStore<{ drafts: Record<string, GoalDraft> }>(() => ({
  drafts: {},
}));

function put(chatId: string, draft: GoalDraft | null): void {
  const { [chatId]: was, ...rest } = useGoalDraftStore.getState().drafts;
  if (draft === null && was === undefined) return;
  useGoalDraftStore.setState({ drafts: draft === null ? rest : { ...rest, [chatId]: draft } });
  try {
    if (draft === null) platform().storage.remove(PREFIX + chatId);
    else platform().storage.set(PREFIX + chatId, JSON.stringify(draft));
    storageWorked();
  } catch (err) {
    draftRefused(err, 'draftNotSaved');
  }
}

whenConfigured(() => {
  const { storage } = platform();
  const drafts = storage
    .keys(PREFIX)
    .map((key) => [key.slice(PREFIX.length), JSON.parse(storage.getString(key)!) as GoalDraft]);
  useGoalDraftStore.setState({ drafts: Object.fromEntries(drafts) as Record<string, GoalDraft> });
});
chatRemoved.subscribe((chatId) => put(chatId, null));

export const newGoalLineId = (): string =>
  `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const drafted = (draft: GoalDraft, set: GoalSetView | null): GoalLines =>
  rebaseLines(draft.base, goalLines(set), draft.lines);

/** The goal's lines as the person has them, never none: an empty goal is one blank line to type in. */
export function useGoalOutline(
  chatId: string,
  set: GoalSetView | null,
): { lines: GoalLines; edit: (lines: GoalLines) => void } {
  const draft = useGoalDraftStore((s) => s.drafts[chatId]);
  const [blank] = useState((): GoalLine[] => [{ id: newGoalLineId(), text: '', depth: 0 }]);
  const lines = useMemo(() => {
    const now = draft ? drafted(draft, set) : goalLines(set);
    return now.length === 0 ? blank : now;
  }, [draft, set, blank]);
  return { lines, edit: (next) => put(chatId, { base: goalLines(set), lines: next }) };
}

/** The chat's goal with the edits still waiting to be sent in it; undefined while the chat is not loaded. */
function goalNow(chatId: string): GoalSetView | null | undefined {
  const row = useChatStore.getState().chats[chatId];
  const now = foldChats(row ? [row] : [], outbox.list()).find((r) => r.chatId === chatId);
  return now && (now.goalSet ?? null);
}

/** Drafts on their way into the outbox: closing twice is one edit. */
const sending = new WeakSet<GoalDraft>();

/** The goal was closed: what was typed into it is sent, and the draft goes once that is stored. */
export function sendGoalEdit(chatId: string): void {
  const draft = useGoalDraftStore.getState().drafts[chatId];
  if (draft === undefined || sending.has(draft)) return;
  const set = goalNow(chatId);
  // Measured against no goal at all, the edit would read as the whole of it: it waits for the chat.
  if (set === undefined) return;
  const lines = drafted(draft, set).filter((line) => line.text.trim() !== '');
  if (sameLines(lines, goalLines(set))) return put(chatId, null);
  sending.add(draft);
  submitChange('chat.goal', { chatId, goals: goalInput(lines) }).then(
    () => {
      storageWorked();
      if (useGoalDraftStore.getState().drafts[chatId] === draft) put(chatId, null);
    },
    (err: unknown) => {
      sending.delete(draft);
      sendRefused(err);
    },
  );
}

export function clearGoal(chatId: string): void {
  put(chatId, null);
  changeNow('chat.goal', { chatId, goals: null });
}

/** One more step at the goal's end. */
export const addToGoal = (chatId: string, text: string): void =>
  changeNow('chat.goal', {
    chatId,
    goals: goalWithStep(goalNow(chatId) ?? null, newGoalLineId(), text),
  });
