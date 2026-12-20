// The composer's built-in slash commands (spec/04 § Goals, § Model; patch/todo.md
// `/remind`; 02-host.md § Self-wake `/loop`; `/clear`), parsed by
// the grammar shared with web (@patch/client slashParsers). Each runs INSTEAD of sending a turn, except
// `/goal <text>`, which opens the goal editor on the text; confirming sets the
// goal and sends the text as the turn.

import { errorCopy, type ErrorTitle, type ReminderEvery } from '@patch/wire';
import {
  CLEAR_COMMAND_DESCRIPTION,
  CLEAR_COMMAND_NAME,
  GOAL_COMMAND_DESCRIPTION,
  GOAL_COMMAND_NAME,
  matchModel,
  parseClearCommand,
  parseGoalCommand,
  parseLoopCommand,
  parseModelCommand,
  parseReminderCommand,
  resolveStartAt,
  type ModelOption,
} from '@patch/client';
import type { PushErrorOptions } from '../stores/uiStore';

export const SLASH_COMMANDS = [
  { name: CLEAR_COMMAND_NAME, description: CLEAR_COMMAND_DESCRIPTION },
  { name: GOAL_COMMAND_NAME, description: GOAL_COMMAND_DESCRIPTION },
  {
    name: 'remind',
    description: 'Set the chat reminder: /remind [every 10 turns|30m] <text>; bare clears it',
  },
  { name: 'loop', description: 'Re-send a message on an interval; bare /loop stops it' },
  { name: 'model', description: 'Change the chat model: /model <name>' },
] as const;

export interface SlashDeps {
  chatId: string;
  hostId: string | null;
  reminder: string | null;
  reminderEvery: ReminderEvery | null;
  clearGoal(): void;
  editGoal(goal: string, message: string): void;
  setReminder(reminder: string | null, every?: ReminderEvery | null): void;
  clearTimeline(): void;
  chooseModel(modelId: string): void;
  pushError(title: ErrorTitle, opts?: PushErrorOptions): void;
  api: {
    setReminder(
      chatId: string,
      reminder: string | null,
      every?: ReminderEvery | null,
    ): Promise<unknown>;
    setLoop(
      chatId: string,
      loop: { message: string; every: string; in?: string; at?: string } | null,
    ): Promise<unknown>;
    models(hostId: string): Promise<{ models: ModelOption[] }>;
  };
}

type SlashResult = { handled: true } | { handled: false; text: string };

export function runSlashCommand(text: string, d: SlashDeps): SlashResult {
  if (parseClearCommand(text)) {
    d.clearTimeline();
    return { handled: true };
  }

  const goal = parseGoalCommand(text);
  if (goal.isGoal) {
    if (goal.goal === null) d.clearGoal();
    else d.editGoal(goal.goal, goal.message);
    return { handled: true };
  }

  const reminder = parseReminderCommand(text);
  if (reminder.isReminder) {
    if (reminder.error !== undefined) {
      d.pushError(errorCopy.failed('set reminder'), { detail: reminder.error });
      return { handled: true };
    }
    const prev = d.reminder;
    const prevEvery = d.reminderEvery;
    d.setReminder(reminder.reminder, reminder.every);
    void d.api.setReminder(d.chatId, reminder.reminder, reminder.every).catch((e: Error) => {
      d.setReminder(prev, prevEvery);
      d.pushError(errorCopy.failed('set reminder'), { detail: e });
    });
    return { handled: true };
  }

  const loop = parseLoopCommand(text);
  if (loop.isLoop) {
    if (loop.every === null) {
      void d.api.setLoop(d.chatId, null).catch((e: Error) => {
        d.pushError(errorCopy.failed('stop loop'), { detail: e });
      });
    } else if (loop.message === null) {
      d.pushError(errorCopy.title('invalidCommand'), {
        detail: 'Usage: /loop <interval> [--in <delay> | --at <HH:MM>] <message>',
      });
    } else if (loop.startIn !== undefined && loop.startAt !== undefined) {
      d.pushError(errorCopy.title('invalidCommand'), {
        detail: '/loop takes --in or --at, not both',
      });
    } else {
      const startAt = loop.startAt === undefined ? undefined : resolveStartAt(loop.startAt);
      if (startAt === null) {
        d.pushError(errorCopy.title('invalidCommand'), {
          detail: `Can’t read --at ${loop.startAt}. Use HH:MM or a date.`,
        });
        return { handled: true };
      }
      void d.api
        .setLoop(d.chatId, {
          every: loop.every,
          message: loop.message,
          ...(loop.startIn !== undefined ? { in: loop.startIn } : {}),
          ...(startAt !== undefined ? { at: startAt } : {}),
        })
        .catch((e: Error) => d.pushError(errorCopy.failed('start loop'), { detail: e }));
    }
    return { handled: true };
  }

  const model = parseModelCommand(text);
  if (model.isModel) {
    const query = model.query;
    if (query === null) {
      d.pushError(errorCopy.title('invalidCommand'), { detail: 'Usage: /model <name>' });
    } else if (d.hostId === null) {
      d.pushError(errorCopy.title('hostNotFound'), { detail: 'This chat has no host' });
    } else {
      void d.api
        .models(d.hostId)
        .then((r) => {
          const match = matchModel(query, r.models);
          if (match.status === 'not_found')
            d.pushError(errorCopy.title('modelNotFound'), { detail: query });
          else if (match.status === 'ambiguous')
            d.pushError(errorCopy.title('severalMatches'), {
              detail: `${query}: ${match.candidates.join(', ')}`,
            });
          else d.chooseModel(match.modelId);
        })
        .catch((e: Error) => d.pushError(errorCopy.failed('switch model'), { detail: e }));
    }
    return { handled: true };
  }

  return { handled: false, text };
}
