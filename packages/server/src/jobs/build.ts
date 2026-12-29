// What a fire says: the prompt a job's templates render to, where the fire came
// from, and the wire event each kind of action sends.

import type {
  ChatInputEvent,
  ChatSpawnRequestEvent,
  JobExecRequestEvent,
  JobSource,
} from '@patch/wire';
import { markWebhookText } from '@patch/wire';
import { ensureChatKeySlug, jobAutonomyPrompt } from '@patch/wire/jobs';
import type { PromptText } from '../prompt-text.js';
import {
  fireView,
  jobSource,
  renderKey,
  newMark,
  renderPrompt,
  webhookMark,
} from './fire-prompt.js';
import type { CreateChat, LiveFire } from './fire.js';
import type { GatePassed } from './gate.js';
import type { Job } from './types.js';

/** A script fire has no chat, so everything keyed on a chat id borrows this one. It is never written to a row's `chatId`. */
export const execFireKey = (fireId: string): string => `exec-${fireId}`;

/** The subject a key names, null when the key renders empty. */
export function keySlug(
  key: string,
  payload: unknown,
  gated: GatePassed | undefined,
): string | null {
  return ensureChatKeySlug(renderKey(key, fireView(payload, gated)));
}

/** What the fire sends and renders from: its view, its first turn and where it came from. */
export interface FireText {
  rendered: string;
  source: JobSource;
  view: unknown;
}

export function fireText(
  job: Job,
  payload: unknown,
  gated: GatePassed | undefined,
  autonomy: string,
): FireText {
  const view = fireView(payload, gated);
  const mark = webhookMark(job);
  return {
    rendered: renderPrompt(job.action, view, mark) ?? '',
    view,
    source: jobSource(job, view, jobAutonomyPrompt(job, autonomy), mark),
  };
}

/** Who a job's script or gate calls Patch as: the chat that wrote it, or nothing for a person's. */
export const runAs = ({
  commandChatId: chatId,
  restricted,
}: Pick<Job, 'commandChatId' | 'restricted'>): Pick<JobExecRequestEvent, 'runAs'> =>
  chatId === undefined ? {} : { runAs: { chatId, ...(restricted ? { restricted } : {}) } };

export interface WireFacts {
  chatKnown: boolean;
  /** Where the record of a chat this fire may create ends; absent for a chat with a new id. */
  nextSeq?: number | undefined;
  /** Set when the fire ran later than due: the time it was due, told in the account's zone. */
  lateDue?: string | undefined;
  promptText: PromptText;
}

/**
 * A webhook fire written without a mark (imported from the old directories, or left by a server
 * from before marking) with one put round its message, so the grant decides what it may do.
 */
export function withWebhookMark(f: LiveFire, job: Job | undefined): LiveFire {
  const d = f.delivery;
  if (d.kind !== 'chat' || d.source.mark !== undefined) return f;
  if (f.trigger !== 'webhook' && job?.trigger.type !== 'webhook') return f;
  const mark = newMark();
  const message = d.message === '' ? '' : markWebhookText(d.message, mark);
  return { ...f, delivery: { ...d, message, source: { ...d.source, mark } } };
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
      ...(d.runAs !== undefined ? { runAs: d.runAs } : {}),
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
    ...(facts.nextSeq !== undefined ? { nextSeq: facts.nextSeq } : {}),
    ...(d.message ? { prompt: d.message } : {}),
    // A goal or loop starts turns with no prompt, and the host still has to know where this came from.
    ...(d.message || d.source.mark !== undefined || d.source.restricted
      ? { source: d.source }
      : {}),
    localId: d.localId,
    ...(model !== undefined ? { model } : {}),
    ...(hidden !== undefined ? { hidden } : {}),
    // Never left to the host's default: a default raised to a blocking mode would park every unattended job.
    permissionMode: permissionMode ?? 'auto',
    ...more,
    ...(name !== undefined ? { name } : {}),
  };
}
