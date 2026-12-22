// What a snooze does on the web beyond the shared flow: the toast with Undo and the move off the open chat.

import { runSnooze, stripMarkdown, type SnoozeGoalDeps, type SnoozeRequest } from '@patch/wire';
import { snoozeDeps as shared, type ChatRow } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { leaveChats } from './leaveChats.js';
import { deriveChatTitle } from './chatTitle.js';

export const snoozeDeps = (): SnoozeGoalDeps =>
  shared({
    toast: (title, undo) => useUiStore.getState().pushNotice(title, { label: 'Undo', run: undo }),
    leave: leaveChats,
  });

export const chatName = (row: ChatRow): string => stripMarkdown(deriveChatTitle(row.name ?? null));

export const snooze = (req: SnoozeRequest): void => void runSnooze(snoozeDeps(), req);
