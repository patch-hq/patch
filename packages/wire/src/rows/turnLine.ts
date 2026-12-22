import type { SystemLine, TriggerSource } from '../line.js';
import { parseAgentReturn } from '../agent-return.js';
import { parseChatSend } from '../chat-send.js';
import {
  hasTaskNotification,
  parseBackgroundTaskNotice,
  taskNotificationSummary,
} from '../background-task.js';
import { firstLine } from './lineText.js';

const TAGGED: readonly [prefix: string, source: TriggerSource][] = [
  ['[wake]', 'wake'],
  ['[watch]', 'watch'],
  ['[todo]', 'todo'],
  ['The user says they have done this:', 'user_done'],
  ['Rejected: ', 'user_rejected'],
];
const FINISHED = /^[^\n]+ finished(?: in the last [^\n.]+)?\.$/;

/** A turn Patch started itself, named by the tag its own wording starts with. */
function triggerFromText(content: string, fallback: TriggerSource): SystemLine {
  const text = content.trimStart();
  for (const [prefix, source] of TAGGED) {
    if (text.startsWith(prefix)) {
      return {
        type: 'trigger',
        source,
        detail: firstLine(text.slice(prefix.length)),
        body: content,
      };
    }
  }
  const pad = /^\[Pad\][^\n]*/.exec(text)?.[0];
  if (pad)
    return { type: 'trigger', source: 'pad', detail: pad.slice('[Pad]'.length), body: content };
  const finished = FINISHED.exec(text.trim())?.[0];
  if (finished)
    return { type: 'trigger', source: 'finished_chats', detail: finished, body: content };
  return { type: 'trigger', source: fallback, detail: firstLine(text), body: content };
}

function backgroundTask(summary: string): SystemLine | null {
  const n = parseBackgroundTaskNotice(summary);
  if (!n) return null;
  return {
    type: 'background_task',
    task: n.kind,
    description: n.description,
    status: n.status,
    exitCode: n.exitCode,
  };
}

/**
 * The line of a user turn Patch sent, read from its own wording: a tagged wake, watch, todo or Pad
 * turn, a batch of finished chats, a background task's end, an agent's return. Null for a person's
 * message and for another chat's `patch_send_to`, which is a "From" card.
 */
export function userTurnLine(turn: {
  content: string;
  origin?: 'user' | 'machine' | undefined;
  jobTrigger?: boolean | undefined;
}): SystemLine | null {
  const { content } = turn;
  if (hasTaskNotification(content)) {
    const summary = taskNotificationSummary(content);
    return (
      (summary !== null ? backgroundTask(summary) : null) ?? {
        type: 'trigger',
        source: 'automated',
        detail: summary ?? 'Background task',
        body: content,
      }
    );
  }
  const returned = parseAgentReturn(content);
  if (returned) return { type: 'agent_returned', ...returned };
  if (turn.jobTrigger) return triggerFromText(content, 'job');
  if (parseChatSend(content)) return null;
  if (turn.origin === 'machine') return triggerFromText(content, 'automated');
  return null;
}
