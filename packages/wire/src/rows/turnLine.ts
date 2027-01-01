import type { SystemLine, TriggerSource } from '../line.js';
import {
  hasTaskNotification,
  parseBackgroundTaskNotice,
  taskNotificationSummary,
} from '../background-task.js';
import { firstLine } from './lineText.js';

function unnamed(content: string, source: TriggerSource): SystemLine {
  return { type: 'trigger', source, detail: firstLine(content.trimStart()), body: content };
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
 * The line of a user turn whose sender stated nothing more (`triggerLineOf`): a background task's
 * end, as Claude Code words it, or a job's or Patch's own turn. Null for a person's message.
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
  if (turn.jobTrigger) return unnamed(content, 'job');
  if (turn.origin === 'machine') return unnamed(content, 'automated');
  return null;
}
