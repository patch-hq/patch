import type { NavigateFunction } from 'react-router-dom';
import {
  errorCopy,
  harnessForModel,
  isReservedSpecialThread,
  modelSupportsEffort,
  type ErrorTitle,
} from '@patch/wire';
import { api } from '../api/rest.js';
import type { PatchWs } from '../api/ws.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';
import { useUiStore } from '../stores/uiStore.js';
import { parseClearCommand } from './clearCommand.js';
import { parseEffortCommand } from './effortCommand.js';
import { setGoal } from '../components/goal/setGoal.js';
import { parseGoalCommand } from './goalCommand.js';
import { matchJob, parseJobCommand } from './jobCommand.js';
import { draftLinkedChat, linkedChatError } from './linkedChat.js';
import { parseLoopCommand, resolveStartAt } from './loopCommand.js';
import { matchModel, parseModelCommand } from './modelCommand.js';
import { getModelCatalog } from './models.js';
import { parseReminderCommand } from './reminderCommand.js';

export interface SlashContext {
  chatId: string;
  row: ChatRow | undefined;
  ws: PatchWs | null;
  navigate: NavigateFunction;
  /** Sends `message` as a turn, as if typed. */
  send(message: string): void;
}

const NO_MATCH = Symbol('no-match');

/** What a command leaves behind: nothing (it replaced the send), or a message that still goes out. */
type Outcome = void | { send: string };

interface SlashCommand {
  run(message: string, ctx: SlashContext): Outcome | typeof NO_MATCH;
}

/** A table entry: `parse` returns the parsed command, or null when the message isn't this command. */
function command<P>(
  parse: (message: string) => P | null,
  run: (parsed: P, ctx: SlashContext) => Outcome,
): SlashCommand {
  return {
    run(message, ctx) {
      const parsed = parse(message);
      return parsed === null ? NO_MATCH : run(parsed, ctx);
    },
  };
}

const notConnected = (): void => useUiStore.getState().pushError(errorCopy.title('notConnected'));
const toast = (title: ErrorTitle, detail: string): void =>
  useUiStore.getState().pushError(title, { detail });

// Order matters: /goal rewrites the message and the rest of the table still sees it.
const COMMANDS: SlashCommand[] = [
  // /clear empties the visible transcript only; the host keeps the history.
  command(
    (m) => (parseClearCommand(m) ? true : null),
    (_p, { chatId, ws }) => {
      ws?.history.reset(chatId);
      useChatStore.getState().clearTimeline(chatId);
    },
  ),

  // /goal <text> opens the editor on the text; confirming sets the goal and sends the text as the turn.
  // A bare /goal clears it and sends nothing.
  command(
    (m) => {
      const p = parseGoalCommand(m);
      return p.isGoal ? p : null;
    },
    (p, { chatId, send }) => {
      if (p.goal === null) {
        void setGoal(chatId, null);
        return p.message === '' ? undefined : { send: p.message };
      }
      const { message } = p;
      useUiStore.getState().openGoalEditor({
        chatId,
        text: p.goal,
        onConfirmed: () => message !== '' && send(message),
      });
    },
  ),

  // /job <name> runs that job once, now.
  command(
    (m) => {
      const p = parseJobCommand(m);
      return p.isJob ? p : null;
    },
    (p) => {
      if (p.query === null) {
        toast(errorCopy.title('invalidCommand'), 'Usage: /job <name>');
        return;
      }
      const query = p.query;
      void (async () => {
        try {
          const { jobs } = (await api.listJobs()) as { jobs: { id: string; name: string }[] };
          const m = matchJob(jobs, query);
          if (m.kind === 'none') toast(errorCopy.title('notFoundMatch'), query);
          else if (m.kind === 'many')
            toast(errorCopy.title('severalMatches'), `${query}: ${m.names.join(', ')}`);
          else await api.runJob(m.id);
        } catch (err) {
          toast(errorCopy.title('jobNotRun'), (err as Error).message);
        }
      })();
    },
  ),

  // /remind <text> sets the chat's reminder; bare /remind clears it.
  command(
    (m) => {
      const p = parseReminderCommand(m);
      return p.isReminder ? p : null;
    },
    (p, { chatId, row }) => {
      if (p.error !== undefined) {
        toast(errorCopy.failed('set reminder'), p.error);
        return;
      }
      const prev = row?.reminder ?? null;
      const prevEvery = row?.reminderEvery ?? null;
      const { setReminder } = useChatStore.getState();
      setReminder(chatId, p.reminder, p.every);
      void api.setReminder(chatId, p.reminder, p.every).catch((err: unknown) => {
        setReminder(chatId, prev, prevEvery);
        toast(errorCopy.failed('set reminder'), (err as Error).message);
      });
    },
  ),

  // /loop arms a durable recurring self-wake through the host's scheduler; the
  // wake bar picks it up off the chat.state echo, so nothing is set optimistically.
  command(
    (m) => {
      const p = parseLoopCommand(m);
      return p.isLoop ? p : null;
    },
    (p, { chatId }) => {
      if (p.every === null) {
        void api.setLoop(chatId, null).catch((err: unknown) => {
          toast(errorCopy.failed('stop loop'), (err as Error).message);
        });
        return;
      }
      if (p.message === null) {
        toast(
          errorCopy.title('invalidCommand'),
          'Usage: /loop <interval> [--in <delay> | --at <HH:MM>] <message>',
        );
        return;
      }
      if (p.startIn !== undefined && p.startAt !== undefined) {
        toast(errorCopy.title('invalidCommand'), '/loop takes --in or --at, not both');
        return;
      }
      let startAt: string | undefined;
      if (p.startAt !== undefined) {
        const iso = resolveStartAt(p.startAt);
        if (iso === null) {
          toast(
            errorCopy.title('invalidCommand'),
            `Can’t read --at ${p.startAt}. Use HH:MM or a date.`,
          );
          return;
        }
        startAt = iso;
      }
      void api
        .setLoop(chatId, {
          every: p.every,
          message: p.message,
          ...(p.startIn !== undefined ? { in: p.startIn } : {}),
          ...(startAt !== undefined ? { at: startAt } : {}),
        })
        .catch((err: unknown) => {
          toast(errorCopy.failed('start loop'), (err as Error).message);
        });
    },
  ),

  // /model <name> switches model like the picker; zero or several matches is a usage error, never a near match.
  command(
    (m) => {
      const p = parseModelCommand(m);
      return p.isModel ? p : null;
    },
    (p, { chatId, row, ws, navigate }) => {
      if (p.query === null) {
        toast(errorCopy.title('invalidCommand'), 'Usage: /model <name>');
        return;
      }
      const result = matchModel(p.query, getModelCatalog().models);
      if (result.status === 'not_found') {
        toast(errorCopy.title('modelNotFound'), p.query);
        return;
      }
      if (result.status === 'ambiguous') {
        toast(errorCopy.title('severalMatches'), `${p.query}: ${result.candidates.join(', ')}`);
        return;
      }
      if (result.modelId === row?.model) return;
      // Another provider's model opens a linked chat, as the picker does (spec/04 § Provider switches).
      if (
        row?.model != null &&
        harnessForModel(result.modelId) !== harnessForModel(row.model) &&
        !isReservedSpecialThread(chatId)
      ) {
        draftLinkedChat(chatId, result.modelId).then(
          (path) => navigate(path),
          (err: unknown) => toast(errorCopy.title('linkedChatFailed'), linkedChatError(err)),
        );
        return;
      }
      if (!ws) return notConnected();
      ws.send({ type: 'chat.model_request', chatId, model: result.modelId });
    },
  ),

  // /effort <level> sets the thinking-effort override; bare /effort clears it.
  command(
    (m) => {
      const p = parseEffortCommand(m);
      return p.isEffort ? p : null;
    },
    (p, { chatId, row, ws }) => {
      if (p.unknown !== null) {
        toast(errorCopy.title('unknownLevel'), p.unknown);
        return;
      }
      if (row?.model != null && !modelSupportsEffort(row.model)) {
        useUiStore.getState().pushError(errorCopy.title('effortUnavailable'));
        return;
      }
      if (p.effort === row?.effort) return;
      if (!ws) return notConnected();
      ws.send({ type: 'chat.effort_request', chatId, effort: p.effort });
    },
  ),
];

/**
 * Runs the first slash command the message is. Returns the message to send as a
 * turn, or null when a command took the place of the send.
 */
export function runSlashCommands(message: string, ctx: SlashContext): string | null {
  let current = message;
  for (const cmd of COMMANDS) {
    const outcome = cmd.run(current, ctx);
    if (outcome === NO_MATCH) continue;
    if (outcome && outcome.send !== undefined) {
      current = outcome.send;
      continue;
    }
    return null;
  }
  return current;
}
