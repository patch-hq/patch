// What a fire says: the prompt a job's templates render to, where the fire came
// from, and the wire event each kind of action sends.

import Mustache from 'mustache';
import type {
  ChatInputEvent,
  ChatInputSource,
  ChatSpawnRequestEvent,
  JobExecRequestEvent,
} from '@patch/wire';
import { ensureChatKeySlug, jobAutonomyPrompt, scriptVerdictLine } from '@patch/wire/jobs';
import type { PromptText } from '../prompt-text.js';
import type { CreateChat, LiveFire } from './fire.js';
import type { GatePassed } from './gate.js';
import type { Job, JobAction } from './types.js';
import { cappedEvent } from './webhook/source.js';

// Escaping is off for every render, passed per render: nothing rendered is HTML,
// and assigning `Mustache.escape` on the shared module would change escaping for
// every other consumer of `mustache` in the server.
const NO_ESCAPE = { escape: (s: string): string => s };

/** A script fire has no chat, so everything keyed on a chat id borrows this one. It is never written to a row's `chatId`. */
export const execFireKey = (fireId: string): string => `exec-${fireId}`;

/**
 * The view a fire's templates render against: the trigger envelope, plus what the
 * fire's gate said if it had one (`{{gate.stdout}}`, `{{gate.verdict}}`). The
 * envelope is always an object; the guard keeps a hand-built payload from
 * throwing inside a fire its gate has already approved.
 */
export function renderView(payload: unknown, gated: GatePassed | undefined): unknown {
  if (gated === undefined) return payload;
  const stdout = gated.gateStdout.trim();
  const envelope = typeof payload === 'object' && payload !== null ? payload : {};
  return { ...envelope, gate: { stdout, verdict: scriptVerdictLine(stdout) ?? '' } };
}

/** An action's first user turn: only what the job wrote, with no framing. */
export function renderPrompt(
  action: JobAction,
  payload: unknown,
  gated?: GatePassed,
): string | undefined {
  if (action.type === 'script') return undefined;
  const hasSkill = action.skill !== undefined && action.skill.length > 0;
  const hasPrompt = action.prompt !== undefined && action.prompt.length > 0;
  const view = renderView(payload, gated);
  const renderedPrompt = hasPrompt
    ? Mustache.render(action.prompt as string, view, {}, NO_ESCAPE)
    : undefined;
  if (hasSkill) {
    // A skill alone is given the payload as JSON, and a gated job's includes its gate's findings.
    const body = renderedPrompt ?? JSON.stringify(view, null, 2);
    return `/${action.skill}\n\n${body}`;
  }
  return renderedPrompt;
}

/** The subject a key names, null when the key renders empty. */
export function keySlug(
  key: string,
  payload: unknown,
  gated: GatePassed | undefined,
): string | null {
  return ensureChatKeySlug(Mustache.render(key, renderView(payload, gated), {}, NO_ESCAPE));
}

/** What the fire sends and renders from: its view, its first turn and where it came from. */
export interface FireText {
  rendered: string;
  source: Extract<ChatInputSource, { kind: 'job' }>;
  view: unknown;
}

export function fireText(
  job: Job,
  payload: unknown,
  gated: GatePassed | undefined,
  autonomy: string,
): FireText {
  const rendered = renderPrompt(job.action, payload, gated) ?? '';
  const view = renderView(payload, gated);
  const { action } = job;
  // A webhook's request rides along when the action has a prompt for it to follow, unless the job opted out.
  const withEvent =
    job.trigger.type === 'webhook' &&
    action.type !== 'script' &&
    action.includePayload !== false &&
    action.prompt !== undefined &&
    action.prompt.length > 0;
  return {
    rendered,
    view,
    source: {
      kind: 'job',
      jobId: job.id,
      name: job.name,
      autonomy: jobAutonomyPrompt(job, autonomy),
      ...(withEvent ? { event: cappedEvent(view) } : {}),
    },
  };
}

export interface WireFacts {
  chatKnown: boolean;
  /** Set when the fire ran later than due: the time it was due, told in the account's zone. */
  lateDue?: string | undefined;
  promptText: PromptText;
}

/**
 * The frame a fire sends, from what it delivers and what is true now. The one place a
 * `continue` is told to spawn its chat or to message it.
 */
export function wireFor(
  f: LiveFire,
  facts: WireFacts,
): ChatSpawnRequestEvent | ChatInputEvent | JobExecRequestEvent {
  const d = f.delivery;
  if (d.kind === 'exec') {
    return {
      type: 'job.exec_request',
      hostId: d.hostId as string,
      jobId: f.jobId,
      fireId: f.id,
      folder: d.folder as string,
      command: d.command,
      timeoutMs: d.timeoutMs,
      payload: d.view,
    };
  }
  const creates = d.create !== undefined && (d.mustCreate === true || !facts.chatKnown);
  const due = facts.lateDue;
  if (!creates) {
    const note = due === undefined ? '' : `${facts.promptText('job.ran-late-note', { due })}\n\n`;
    return {
      type: 'chat.input',
      chatId: d.chatId,
      message: note + d.message,
      localId: d.localId,
      source: d.source,
    };
  }
  const name =
    due === undefined
      ? undefined
      : facts.promptText('job.ran-late-name', { name: f.jobName ?? f.jobId, due });
  const { model, hidden, permissionMode, ...more } = d.create as CreateChat;
  return {
    type: 'chat.spawn_request',
    hostId: d.hostId as string,
    folder: d.folder as string,
    chatId: d.chatId,
    ...(d.message ? { prompt: d.message, source: d.source } : {}),
    localId: d.localId,
    ...(model !== undefined ? { model } : {}),
    ...(hidden !== undefined ? { hidden } : {}),
    // Never left to the host's default: a default raised to a blocking mode would park every unattended job.
    permissionMode: permissionMode ?? 'auto',
    ...more,
    ...(name !== undefined ? { name } : {}),
  };
}
