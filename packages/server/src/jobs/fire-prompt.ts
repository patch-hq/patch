// What a fire says: the view its templates render against, the message the
// job wrote for it, and the source record that travels with that message
// (spec/08 § Action, § Webhook text in a prompt).
//
// Nothing rendered here is HTML (a prompt is a turn in a chat, a key is a
// chat-key slug), so escaping is off, and it is off per render: setting
// `Mustache.escape` on the shared module would change it for every other user
// of `mustache` in the server.

import { randomBytes } from 'node:crypto';
import Mustache from 'mustache';
import { markWebhookText, type JobSource } from '@patch/wire';
import { scriptVerdictLine } from '@patch/wire/jobs';
import type { Job, JobAction } from './types.js';
import { cappedEvent } from './webhook/source.js';

const NO_ESCAPE = { escape: (s: string): string => s };

/**
 * What a passing gate hands to the fire it let through (spec/08 § Gate).
 * `gateOutput` is both streams, tailed, for the run row a person reads;
 * `gateStdout` is the half the action may read.
 */
export interface GatePassed {
  gateOutput: string;
  gateStdout: string;
}

/**
 * The view a fire's templates render against: the trigger's envelope
 * (`{ payload, … }`, which is why prompts say `{{payload.…}}`) and, beside it,
 * what this fire's gate printed: `{{gate.stdout}}`, trimmed, and
 * `{{gate.verdict}}`, its last line. Stdout only: stderr is where a gate's
 * accidents land, and a traceback must not be read as a briefing.
 */
export function fireView(payload: unknown, gated: GatePassed | undefined): unknown {
  if (gated === undefined) return payload;
  const stdout = gated.gateStdout.trim();
  const envelope = typeof payload === 'object' && payload !== null ? payload : {};
  return { ...envelope, gate: { stdout, verdict: scriptVerdictLine(stdout) ?? '' } };
}

/** A key template (`action.key`, `queueing.key`) rendered; the caller slugs it, so it is never prompt text. */
export function renderKey(key: string, view: unknown): string {
  return Mustache.render(key, view, {}, NO_ESCAPE);
}

/**
 * The mark for one fire of a webhook job into a chat, new each time so no
 * request can know it. Undefined for a fire that carries no request text: any
 * other trigger makes its own payload, and a script takes its payload as data.
 */
export function webhookMark(job: Job): string | undefined {
  return job.trigger.type === 'webhook' && job.action.type !== 'script'
    ? randomBytes(8).toString('hex')
    : undefined;
}

/** `value` with every string in it inside the mark. An empty string stays empty, so a section over it still does not render. */
function marked(value: unknown, mark: string): unknown {
  if (typeof value === 'string') return value === '' ? value : markWebhookText(value, mark);
  if (Array.isArray(value)) return value.map((v) => marked(v, mark));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, marked(v, mark)]));
}

/** The view a webhook fire's prompt renders against: what the request sent (`payload`, `headers`) is marked, what the server or a gate added is not. */
function markedView(view: unknown, mark: string): unknown {
  const { payload, headers, ...ours } = view as Record<string, unknown>;
  return { ...ours, payload: marked(payload, mark), headers: marked(headers, mark) };
}

/**
 * An action's first user turn: only what the job wrote, with no framing. With
 * a `mark` (a webhook's fire) every piece of the request that reaches the text
 * is inside it.
 */
export function renderPrompt(action: JobAction, view: unknown, mark?: string): string | undefined {
  // A `script` action delivers no user turn: there is no chat (spec/08 § Action).
  if (action.type === 'script') return undefined;
  const prompt =
    action.prompt !== undefined && action.prompt.length > 0
      ? Mustache.render(
          action.prompt,
          mark === undefined ? view : markedView(view, mark),
          {},
          NO_ESCAPE,
        )
      : undefined;
  if (action.skill === undefined || action.skill.length === 0) return prompt;
  // A skill with no prompt gets the view as JSON for its input. For a webhook
  // that whole block is marked, keys included: a sender chooses those too.
  const json = (): string => {
    const text = JSON.stringify(view, null, 2);
    return mark === undefined ? text : markWebhookText(text, mark);
  };
  return `/${action.skill}\n\n${prompt ?? json()}`;
}

/**
 * Where a job's fire came from, as typed facts: the host frames the agent's
 * text and draws the row from them, so the message carries only what the job
 * wrote. A webhook's request rides along when the action has a prompt for it to
 * follow, unless the job opted out (spec/08 § Action).
 */
export function jobSource(job: Job, view: unknown, autonomy: string, mark?: string): JobSource {
  const { action } = job;
  const withEvent =
    job.trigger.type === 'webhook' &&
    action.type !== 'script' &&
    action.includePayload !== false &&
    action.prompt !== undefined &&
    action.prompt.length > 0;
  return {
    kind: 'job',
    jobId: job.id,
    name: job.name,
    autonomy,
    ...(withEvent ? { event: cappedEvent(view) } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
}
