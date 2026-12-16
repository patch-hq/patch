// Records written before `ChatMessageEvent.line`: the facts live in separate
// fields, or only in the message text. This is the one place that reads either,
// and only `lineOf` calls it. Nothing that draws a line may import this file
// (test/line-imports.test.ts); when the minimum protocol passes the build that
// wrote the last such record, this file and the fields it reads are deleted.

import type { ChatMessageEvent } from '../events.js';
import { callNoteLine, type SystemLine, type TriggerSource } from '../line.js';
import { parseAgentReturn } from '../agent-return.js';
import { parseChatSend } from '../chat-send.js';
import {
  hasTaskNotification,
  parseBackgroundTaskNotice,
  taskNotificationSummary,
} from '../background-task.js';
import { isRecoveryNotice } from '../recovery-line.js';
import { firstLine } from './lineText.js';
import { triggerLineOf } from './triggerLine.js';

// Goal notices written before the `goal` line: fixed text, Patch's own on both ends.
const OUTCOME_LINE = /^\[goal: (met|impossible)\]\n([\s\S]*)$/;
const APPEAL_LINE = /^\[goal appeal: (appealed|accepted|rejected)\]\n([\s\S]*)$/;

const CALL_PREFIX = '[call] ';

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
  const body = content;
  for (const [prefix, source] of TAGGED) {
    if (text.startsWith(prefix)) {
      return { type: 'trigger', source, detail: firstLine(text.slice(prefix.length)), body };
    }
  }
  const pad = /^\[Pad\][^\n]*/.exec(text)?.[0];
  if (pad) return { type: 'trigger', source: 'pad', detail: pad.slice('[Pad]'.length), body };
  const finished = FINISHED.exec(text.trim())?.[0];
  if (finished) return { type: 'trigger', source: 'finished_chats', detail: finished, body };
  return { type: 'trigger', source: fallback, detail: firstLine(text), body };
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

function fromTypedFields(e: ChatMessageEvent): SystemLine | null {
  if (e.permissionModeChange !== undefined) {
    return {
      type: 'approval_mode',
      mode: e.permissionModeChange,
      ...(e.permissionModeChangeAutomatic ? { automatic: true as const } : {}),
    };
  }
  if (e.compaction) return { type: 'compaction', ...e.compaction };
  if (e.hostOffline) return { type: 'host_offline', ...e.hostOffline };
  if (e.accountSwitch) return { type: 'account_switch', ...e.accountSwitch };
  if (e.sessionGone) return { type: 'session_gone' };
  if (e.handoffLink) return { type: 'linked_chat', chatId: e.handoffLink.chatId };
  if (e.sessionChange) {
    const { harness, model, seededMessages } = e.sessionChange;
    return { type: 'provider_switch', harness, model, seededMessages };
  }
  return triggerLineOf(e, e.content) ?? null;
}

type GoalOutcome = 'met' | 'impossible';

function goalOutcomeLine(outcome: GoalOutcome, reason: string): SystemLine {
  return {
    type: 'goal',
    kind: outcome,
    index: 0,
    title: '',
    done: 0,
    total: 0,
    reason: reason.trim(),
  };
}

const EVENT_MARK = '\n\nTrigger event:\n```json\n';

/** A webhook line written before `event` had the request only inside its text, after the last "Trigger event:" mark. */
function eventInText(body: string, sender: string): Record<string, unknown> {
  const start = body.lastIndexOf(EVENT_MARK) + EVENT_MARK.length;
  try {
    const event: unknown = JSON.parse(body.slice(start, body.lastIndexOf('\n```')));
    if (typeof event === 'object' && event !== null) return event as Record<string, unknown>;
  } catch {
    // A request cut at the prompt's cap is not whole JSON: only the sender is known.
  }
  return { webhook: { name: sender } };
}

/**
 * A line stored on a record before the `goal` line replaced `goal_outcome`, or before a webhook
 * line carried its `event`: the line each became. Every other stored line is current and passes through.
 */
export function storedLine(line: SystemLine): SystemLine {
  const stored = line as
    | SystemLine
    | { type: 'goal_outcome'; outcome: GoalOutcome; reason: string };
  if (stored.type === 'goal_outcome') return goalOutcomeLine(stored.outcome, stored.reason);
  if (stored.type === 'trigger' && stored.webhook !== undefined) {
    const { webhook, ...rest } = stored;
    return { ...rest, detail: webhook.line, event: eventInText(stored.body, webhook.sender) };
  }
  return stored;
}

function fromSystemText(content: string): SystemLine {
  if (content.startsWith(CALL_PREFIX)) {
    const text = content.slice(CALL_PREFIX.length);
    return callNoteLine(text);
  }
  const task = backgroundTask(content);
  if (task) return task;
  const outcome = OUTCOME_LINE.exec(content);
  if (outcome) return goalOutcomeLine(outcome[1] as GoalOutcome, outcome[2] ?? '');
  const appeal = APPEAL_LINE.exec(content);
  if (appeal)
    return {
      type: 'goal_appeal',
      result: appeal[1] as 'appealed' | 'accepted' | 'rejected',
      reason: (appeal[2] ?? '').trim(),
    };
  return { type: 'notice', text: content };
}

function fromUserText(e: ChatMessageEvent): SystemLine | null {
  const { content } = e;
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
  if (e.jobTrigger) return triggerFromText(content, 'job');
  // Another chat's `patch_send_to` is a "From" card, whoever started the turn.
  if (parseChatSend(content)) return null;
  if (e.origin === 'machine') return triggerFromText(content, 'automated');
  return null;
}

/** The line an older record is, or null for a person's message or the agent's reply. */
export function legacyLine(e: ChatMessageEvent): SystemLine | null {
  // A failure is an error row and the retired recovery lines draw nothing: neither is a line.
  if (e.error || isRecoveryNotice(e)) return null;
  const typed = fromTypedFields(e);
  if (typed) return typed;
  // A side thread's conclusion is a card, not a line.
  if (e.role === 'system') return e.branchSendBack ? null : fromSystemText(e.content);
  if (e.role === 'user') return fromUserText(e);
  return null;
}
