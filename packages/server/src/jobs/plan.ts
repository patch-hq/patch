// What a fire is, made from a job: which chat it lands in, what it delivers, the
// queue it is limited within and the host it is addressed to. Facts about the
// world come in through the context; nothing here sends or stores.

import { APP_ITEM_TITLE_MAX } from '@patch/wire';
import { ensureChatId, SCRIPT_ACTION_DEFAULT_TIMEOUT_MS } from '@patch/wire/jobs';
import type { Append } from './append.js';
import { fireText, keySlug, runAs } from './build.js';
import { renderKey } from './fire-prompt.js';
import type { CreateChat, Delivery, LiveFire } from './fire.js';
import type { GatePassed } from './gate.js';
import { digestPayload } from './logs.js';
import type { RunTrigger } from './outcomes.js';
import { limitOf } from './rules.js';
import type { Job, JobAction } from './types.js';

export interface PlanContext {
  newId: () => string;
  nowMs: () => number;
  autonomyPrompt: () => string;
  defaultModel: () => string | undefined;
  append: Append;
  chatLive: (chatId: string) => boolean;
  chatHost: (chatId: string) => string | null;
}

export type Planned = { refused: string } | { fire: LiveFire };

type CreatingAction = Extract<JobAction, { type: 'spawn' | 'continue' }>;

/** A key that renders empty names no subject, and falling back to the job-wide queue or chat would merge unrelated ones. */
const emptyKey = (what: string, key: string, instead: string): Planned => ({
  refused: `${what} "${key}" rendered empty for this payload, so the fire names no subject — ${instead}`,
});

/** The fire an action makes, or the reason it cannot be addressed. */
export function planFire(
  ctx: PlanContext,
  job: Job,
  payload: unknown,
  trigger: RunTrigger,
  gated: GatePassed | undefined,
  fireId: string,
): Planned {
  const action = job.action;
  const text = fireText(job, payload, gated, ctx.autonomyPrompt());
  const localId = `job-${job.id}-${fireId}`;

  // `queue` is the bare limit plus, with a key, a limit per subject; the older
  // `concurrency` is `queue` without a key. `parallel` and `append` carry no
  // limit: append serialises by appending.
  const queueing = job.queueing;
  const limit = limitOf(job);
  let scope: string | undefined;
  if (queueing?.mode === 'queue' && queueing.key !== undefined) {
    const slug = keySlug(queueing.key, payload, gated);
    if (slug === null) {
      return emptyKey(
        'queueing.key',
        queueing.key,
        'a keyed queue will not fall back to the job-wide queue',
      );
    }
    scope = `${job.id}#${slug}`;
  }

  // The host THIS fire is addressed to: the action's own for a folder-addressed
  // one, the host its target chat lives on for a `message`.
  const hostId = action.type === 'message' ? ctx.chatHost(action.chatId) : action.hostId;
  const folder = action.type === 'message' ? undefined : action.folder;
  const where = { hostId, ...(folder !== undefined ? { folder } : {}) };

  const createOf = (a: CreatingAction): CreateChat => {
    const model = a.model ?? ctx.defaultModel();
    return {
      ...(model !== undefined ? { model } : {}),
      hidden: a.startHidden === true,
      ...(a.permissionMode !== undefined ? { permissionMode: a.permissionMode } : {}),
      ...(a.preferredAccountId !== undefined ? { preferredAccountId: a.preferredAccountId } : {}),
      ...(job.disabledTools?.length ? { disabledTools: job.disabledTools } : {}),
      ...(a.goals !== undefined ? { goals: a.goals } : {}),
      ...(a.loop !== undefined ? { loop: a.loop } : {}),
    };
  };
  const chat = (
    chatId: string,
    extra: Partial<Extract<Delivery, { kind: 'chat' }>> = {},
  ): Delivery => ({
    kind: 'chat',
    actionType: action.type,
    ...where,
    chatId,
    localId,
    message: text.rendered,
    source: text.source,
    ...extra,
  });

  let delivery: Delivery;
  if (action.type === 'script') {
    delivery = {
      kind: 'exec',
      ...where,
      timeoutMs: action.timeoutMs ?? SCRIPT_ACTION_DEFAULT_TIMEOUT_MS,
      command: action.command,
      view: text.view,
      ...runAs(job),
    };
  } else if (action.type === 'spawn') {
    const chatId = ctx.newId();
    delivery = chat(chatId, { create: createOf(action), mustCreate: true });
  } else if (action.type === 'continue') {
    let slug: string | undefined;
    if (action.key !== undefined) {
      const keyed = keySlug(action.key, payload, gated);
      if (keyed === null) {
        return emptyKey(
          'action.key',
          action.key,
          'a keyed ensure will not fall back to the job-wide chat',
        );
      }
      slug = keyed;
      // A bare `concurrency` on a keyed continue limits per subject: one
      // subject's long chat must not queue every other subject's fires.
      if (queueing === undefined && limit !== undefined) scope = `${job.id}#${slug}`;
    }
    let chatId = ensureChatId(job.id, slug, ctx.append.generation(job, slug));
    if (action.shareKey === true && slug !== undefined && !ctx.chatLive(chatId)) {
      const shared = ctx.append.sharedChat(slug, job.id);
      if (shared !== null && 'ambiguous' in shared) {
        return {
          refused: `shareKey: subject "${slug}" has live chats in several jobs (${shared.ambiguous.join(', ')}) at the same generation, so the fire will not guess which to join`,
        };
      }
      if (shared !== null) chatId = shared.chatId;
    }
    let appItem: { app: string; id: string; title: string } | undefined;
    if (action.appItem !== undefined) {
      const said = (template: string): string =>
        renderKey(template, text.view).replace(/\s+/g, ' ').trim();
      const id = said(action.appItem.id);
      const title = said(action.appItem.title).slice(0, APP_ITEM_TITLE_MAX);
      if (id === '' || title === '') {
        return emptyKey(
          id === '' ? 'action.appItem.id' : 'action.appItem.title',
          id === '' ? action.appItem.id : action.appItem.title,
          'the chat cannot be tied to an item without it',
        );
      }
      appItem = { app: action.appItem.app, id, title };
    }
    delivery = chat(chatId, {
      create: createOf(action),
      ...(appItem !== undefined ? { appItem } : {}),
      ...(action.model !== undefined ? { model: action.model } : {}),
    });
  } else {
    delivery = chat(action.chatId);
  }

  const fire: LiveFire = {
    id: fireId,
    jobId: job.id,
    jobName: job.name,
    trigger,
    createdAt: ctx.nowMs(),
    payloadDigest: digestPayload(payload),
    state: 'waiting_host',
    slot: false,
    delivery,
    ...(scope !== undefined ? { scope } : {}),
    ...(limit !== undefined ? { limit } : {}),
    // One fire is one row, so the gate's reason rides along to the row the action writes.
    ...(gated !== undefined && gated.gateOutput.length > 0 ? { gateOutput: gated.gateOutput } : {}),
  };
  return { fire };
}
