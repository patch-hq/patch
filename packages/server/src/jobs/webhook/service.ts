// What a webhook is for the people and chats that manage them: create, rotate
// and delete addresses, read the log, and a chat's subscriptions. One
// implementation under both the REST routes (the user) and the host bridge
// (a chat's tools), so the rules cannot differ between them. A chat's call
// carries its id and is checked against the access list; the user's does not.

import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';
import {
  KEEP_OLD_FOR_MS,
  webhookPreset,
  type KeepOldFor,
  type WebhookAccess,
  type WebhookAddressCreate,
  type WebhookAddressView,
  type WebhookCheck,
  type WebhookGroupView,
  type WebhookRequest,
  type WebhookRequestPage,
  type WebhookRequestQuery,
  type WebhookSubscription,
} from '@patch/wire/jobs';
import type { Job, JobsInterface } from '../types.js';
import { JobValidationError } from '../validate.js';
import type { AddressBook } from './addresses.js';
import type { AccessStore } from './access.js';
import { RequestQueryError, type RequestLog } from './requests.js';

export type ServiceErrorCode = 'not_found' | 'invalid_input' | 'forbidden' | 'conflict';

export class WebhookServiceError extends Error {
  constructor(
    readonly code: ServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WebhookServiceError';
  }
}

export const ACCESS_REFUSAL =
  'This chat is not allowed to do that. The user must allow it in Jobs → Webhooks → Chat access.';

/** The check a tool's "bearer" and "other" senders mean. */
export const BEARER_CHECK: WebhookCheck = {
  type: 'token',
  from: { in: 'header', name: 'authorization' },
  prefix: 'Bearer ',
};
export const OTHER_CHECK: WebhookCheck = {
  type: 'token',
  from: { in: 'header', name: 'x-webhook-secret' },
};

export type Target = { kind: 'webhook'; id: string } | { kind: 'group'; id: string };

export interface WebhookServiceDeps {
  jobs: JobsInterface & AddressBook;
  requests: RequestLog;
  access: AccessStore;
  nowMs?: () => number;
  /** Test hook. */
  secret?: () => string;
  idGenerator?: () => string;
}

/** A webhook as a chat's tools see it. */
export interface WebhookInfo {
  id: string;
  name: string;
  /** The preset's label, `bearer`, or `other`. */
  sender: string;
  /** `/api/webhooks/<id>`: the server's address goes in front. */
  path: string;
  groups: { id: string; name: string }[];
  requestsToday: number;
  /** Present only for a chat with access. */
  secret?: string;
  listeners?: { jobs: { id: string; name: string }[]; chats: string[] };
}

export class WebhookService {
  private readonly nowMs: () => number;
  private readonly makeSecret: () => string;

  constructor(private readonly deps: WebhookServiceDeps) {
    this.nowMs = deps.nowMs ?? ((): number => Date.now());
    this.makeSecret = deps.secret ?? ((): string => randomBytes(24).toString('hex'));
  }

  // ---- access -------------------------------------------------------------

  allows(chatId: string): boolean {
    return this.deps.access.allows(chatId);
  }

  /** Throws unless the chat is on the access list. */
  requireAccess(chatId: string): void {
    if (!this.allows(chatId)) throw new WebhookServiceError('forbidden', ACCESS_REFUSAL);
  }

  getAccess(): WebhookAccess {
    return this.deps.access.get();
  }

  setAccess(next: WebhookAccess): WebhookAccess {
    return this.deps.access.set(next);
  }

  // ---- lookups ------------------------------------------------------------

  /** An address by id, or by name when that is unambiguous (ignoring case). */
  resolveAddress(ref: string): WebhookAddressView {
    const byId = this.deps.jobs.getAddress(ref);
    if (byId) return byId;
    const want = ref.trim().toLowerCase();
    const named = this.deps.jobs.listAddresses().filter((a) => a.name.toLowerCase() === want);
    if (named.length === 1) return named[0] as WebhookAddressView;
    if (named.length > 1) {
      throw new WebhookServiceError(
        'invalid_input',
        `${named.length} webhooks are named "${ref}" (${named.map((a) => a.id).join(', ')}): use the id`,
      );
    }
    throw new WebhookServiceError('not_found', `no webhook "${ref}"`);
  }

  resolveGroup(ref: string): WebhookGroupView {
    const byId = this.deps.jobs.getGroup(ref);
    if (byId) return byId;
    const want = ref.trim().toLowerCase();
    const named = this.deps.jobs.listGroups().filter((g) => g.name.toLowerCase() === want);
    if (named.length === 1) return named[0] as WebhookGroupView;
    throw new WebhookServiceError('not_found', `no group "${ref}"`);
  }

  private senderLabel(a: WebhookAddressView): string {
    if (a.preset) return webhookPreset(a.preset)?.label ?? a.preset;
    if (a.check.type === 'token' && a.check.from.name === 'authorization') return 'bearer';
    return 'other';
  }

  /** The webhook as a chat sees it; `withSecrets` is only for a chat with access. */
  describe(a: WebhookAddressView, withSecrets: boolean): WebhookInfo {
    const groups = (a.groups ?? []).flatMap((id) => {
      const g = this.deps.jobs.getGroup(id);
      return g ? [{ id, name: g.name }] : [];
    });
    const jobs = [
      ...this.deps.jobs.jobsOnAddress(a.id),
      ...(a.groups ?? []).flatMap((g) => this.deps.jobs.jobsOnGroup(g)),
    ];
    return {
      id: a.id,
      name: a.name,
      sender: this.senderLabel(a),
      path: `/api/webhooks/${a.id}`,
      groups,
      requestsToday: this.deps.requests.countSince(a.id, startOfDay(this.nowMs())),
      ...(withSecrets && a.secret !== undefined ? { secret: a.secret } : {}),
      listeners: {
        jobs: jobs.map((j) => ({ id: j.id, name: j.name })),
        chats: [...new Set(jobs.flatMap((j) => (j.ownerChatId ? [j.ownerChatId] : [])))],
      },
    };
  }

  // ---- addresses ----------------------------------------------------------

  private checkFor(body: {
    preset?: string | undefined;
    bearer?: true | undefined;
    check?: WebhookCheck | undefined;
  }): { check: WebhookCheck; preset?: string; handshake?: WebhookAddressView['handshake'] } {
    const given = [body.preset, body.bearer, body.check].filter((v) => v !== undefined).length;
    if (given !== 1) {
      throw new WebhookServiceError(
        'invalid_input',
        'give exactly one of `preset`, `bearer` and `check`',
      );
    }
    if (body.bearer) return { check: BEARER_CHECK };
    if (body.check) return { check: body.check };
    const preset = webhookPreset(body.preset);
    if (!preset) throw new WebhookServiceError('invalid_input', `unknown sender "${body.preset}"`);
    return {
      check: preset.check,
      preset: preset.id,
      ...(preset.handshake ? { handshake: preset.handshake } : {}),
    };
  }

  /** A new webhook on its own, with a generated secret where a check needs one. */
  createAddress(body: WebhookAddressCreate): { address: WebhookAddressView; secret?: string } {
    const { check, preset, handshake } = this.checkFor(body);
    const secret =
      check.type === 'none' || handshake?.type === 'saveSecret' ? undefined : this.makeSecret();
    try {
      const address = this.deps.jobs.createStandaloneAddress({
        id: `a_${(this.deps.idGenerator ?? ulid)()}`,
        name: body.name.trim(),
        ...(preset !== undefined ? { preset } : {}),
        ...(secret !== undefined ? { secret } : {}),
        check,
        ...(handshake ? { handshake } : {}),
        ...(body.groups ? { groups: body.groups } : {}),
      });
      return { address, ...(secret !== undefined ? { secret } : {}) };
    } catch (err) {
      throw asServiceError(err);
    }
  }

  /** Sender in a tool's words: a preset id or label, `bearer`, or `other`. */
  senderToCheck(sender: string): {
    preset?: string;
    bearer?: true;
    check?: WebhookCheck;
  } {
    const s = sender.trim().toLowerCase();
    if (s === 'bearer') return { bearer: true };
    if (s === 'other') return { check: OTHER_CHECK };
    const preset = webhookPreset(s.replace(/[\s_-]/g, ''));
    if (!preset) {
      throw new WebhookServiceError(
        'invalid_input',
        `unknown sender "${sender}": use a preset such as GitHub or Stripe, "bearer" or "other"`,
      );
    }
    return { preset: preset.id };
  }

  /** A new secret; the old one keeps working for `keepOldFor`. Returns the new secret. */
  rotate(
    id: string,
    keepOldFor: KeepOldFor = 'none',
  ): { address: WebhookAddressView; secret: string } {
    const current = this.resolveAddress(id);
    if (current.check.type === 'none') {
      throw new WebhookServiceError('invalid_input', 'this webhook has no secret to rotate');
    }
    const secret = this.makeSecret();
    const keep = KEEP_OLD_FOR_MS[keepOldFor];
    try {
      const address = this.deps.jobs.rotateSecret(
        current.id,
        secret,
        keep > 0 ? this.nowMs() + keep : null,
      );
      return { address, secret };
    } catch (err) {
      throw asServiceError(err);
    }
  }

  endPreviousSecret(id: string): WebhookAddressView {
    const current = this.resolveAddress(id);
    try {
      return this.deps.jobs.endPreviousSecret(current.id);
    } catch (err) {
      throw asServiceError(err);
    }
  }

  /** Put an address in exactly these groups. */
  setAddressGroups(id: string, groupIds: string[]): WebhookAddressView {
    const a = this.resolveAddress(id);
    const want = new Set(groupIds);
    const have = new Set(a.groups ?? []);
    try {
      for (const g of want) if (!have.has(g)) this.deps.jobs.addToGroup(g, [a.id]);
      for (const g of have) if (!want.has(g)) this.deps.jobs.removeFromGroup(g, [a.id]);
    } catch (err) {
      throw asServiceError(err);
    }
    return this.resolveAddress(a.id);
  }

  deleteAddress(id: string): { endedSubscriptions: { id: string; chatId: string }[] } {
    const current = this.resolveAddress(id);
    const ended = this.deps.jobs
      .jobsOnAddress(current.id)
      .flatMap((j) => (j.ownerChatId ? [{ id: j.id, chatId: j.ownerChatId }] : []));
    try {
      this.deps.jobs.deleteAddress(current.id);
    } catch (err) {
      throw asServiceError(err);
    }
    this.deps.requests.removeAddress(current.id);
    return { endedSubscriptions: ended };
  }

  // ---- groups -------------------------------------------------------------

  deleteGroup(ref: string): { endedSubscriptions: { id: string; chatId: string }[] } {
    const g = this.resolveGroup(ref);
    const ended = this.deps.jobs
      .jobsOnGroup(g.id)
      .flatMap((j) => (j.ownerChatId ? [{ id: j.id, chatId: j.ownerChatId }] : []));
    try {
      this.deps.jobs.deleteGroup(g.id);
    } catch (err) {
      throw asServiceError(err);
    }
    return { endedSubscriptions: ended };
  }

  // ---- the request log ----------------------------------------------------

  async requestsOfAddress(ref: string, query: WebhookRequestQuery): Promise<WebhookRequestPage> {
    const a = this.resolveAddress(ref);
    return this.readLog([a], query);
  }

  async requestsOfGroup(ref: string, query: WebhookRequestQuery): Promise<WebhookRequestPage> {
    const g = this.resolveGroup(ref);
    const addresses = this.deps.jobs.listAddresses().filter((a) => a.groups?.includes(g.id));
    return this.readLog(addresses, query);
  }

  private async readLog(
    addresses: WebhookAddressView[],
    query: WebhookRequestQuery,
  ): Promise<WebhookRequestPage> {
    try {
      return await this.deps.requests.read(addresses, query);
    } catch (err) {
      if (err instanceof RequestQueryError)
        throw new WebhookServiceError('invalid_input', err.message);
      throw err;
    }
  }

  getRequest(id: string): WebhookRequest {
    const r = this.deps.requests.get(id);
    if (!r) throw new WebhookServiceError('not_found', `no request ${id}`);
    const a = this.deps.jobs.getAddress(r.addressId);
    return a ? { ...r, addressName: a.name } : r;
  }

  // ---- subscriptions (spec/08 § Subscriptions) -----------------------------

  private subscriptionOf(chatId: string, jobId: string): Job {
    const job = this.deps.jobs.get(jobId);
    if (!job || job.subscription !== true || job.ownerChatId !== chatId) {
      // Another chat's subscription is reported as missing, the same as one that is not there.
      throw new WebhookServiceError('not_found', `no subscription ${jobId} in this chat`);
    }
    return job;
  }

  private viewSubscription(job: Job): WebhookSubscription {
    const t = job.trigger;
    const address = t.type === 'webhook' && t.address ? this.deps.jobs.getAddress(t.address) : null;
    const group = t.type === 'webhook' && t.group ? this.deps.jobs.getGroup(t.group) : null;
    return {
      id: job.id,
      description: job.name,
      filter: job.filter ?? null,
      ...(address ? { webhook: { id: address.id, name: address.name } } : {}),
      ...(group ? { group: { id: group.id, name: group.name } } : {}),
      pending: !job.enabled && job.ownerChatId !== undefined && !this.allows(job.ownerChatId),
    };
  }

  /**
   * A subscription for `chatId`. Without access it is made switched off, and
   * `pending` says the user is to be asked.
   */
  subscribe(
    chatId: string,
    target: Target,
    filter: string,
    description: string,
  ): { subscription: WebhookSubscription; pending: boolean; target: { id: string; name: string } } {
    const resolved =
      target.kind === 'webhook' ? this.resolveAddress(target.id) : this.resolveGroup(target.id);
    const allowed = this.allows(chatId);
    let job: Job;
    try {
      job = this.deps.jobs.create({
        name: description,
        enabled: allowed,
        trigger:
          target.kind === 'webhook'
            ? { type: 'webhook', address: resolved.id }
            : { type: 'webhook', group: resolved.id },
        filter,
        action: { type: 'message', chatId, prompt: description, includePayload: true },
        ownerChatId: chatId,
        subscription: true,
      });
    } catch (err) {
      throw asServiceError(err);
    }
    return {
      subscription: this.viewSubscription(job),
      pending: !allowed,
      target: { id: resolved.id, name: resolved.name },
    };
  }

  updateSubscription(
    chatId: string,
    jobId: string,
    change: { filter?: string | undefined; description?: string | undefined },
  ): WebhookSubscription {
    this.subscriptionOf(chatId, jobId);
    try {
      const job = this.deps.jobs.patch(jobId, {
        ...(change.filter !== undefined ? { filter: change.filter } : {}),
        ...(change.description !== undefined
          ? {
              name: change.description,
              action: {
                type: 'message',
                chatId,
                prompt: change.description,
                includePayload: true,
              },
            }
          : {}),
      });
      return this.viewSubscription(job);
    } catch (err) {
      throw asServiceError(err);
    }
  }

  subscriptions(chatId: string): WebhookSubscription[] {
    return this.deps.jobs
      .list()
      .filter((j) => j.subscription === true && j.ownerChatId === chatId)
      .map((j) => this.viewSubscription(j));
  }

  unsubscribe(chatId: string, jobId: string): void {
    this.subscriptionOf(chatId, jobId);
    this.deps.jobs.delete(jobId);
  }

  /** Where a subscription's Allow card stands. `gone` is a subscription that was denied or has ended. */
  subscriptionState(jobId: string): { state: 'pending' | 'allowed' | 'gone'; chatId?: string } {
    const job = this.deps.jobs.get(jobId);
    if (!job || job.subscription !== true || job.ownerChatId === undefined)
      return { state: 'gone' };
    return {
      state: !job.enabled && !this.allows(job.ownerChatId) ? 'pending' : 'allowed',
      chatId: job.ownerChatId,
    };
  }

  /** The user allows the chat: it joins the list and its subscription turns on. */
  allowSubscription(jobId: string): { chatId: string; access: WebhookAccess } {
    const job = this.deps.jobs.get(jobId);
    if (!job || job.subscription !== true || job.ownerChatId === undefined) {
      throw new WebhookServiceError('not_found', `no subscription ${jobId}`);
    }
    const access = this.deps.access.allow(job.ownerChatId);
    // Every subscription this chat was waiting on is turned on with it, not only the one answered.
    for (const j of this.deps.jobs.list()) {
      if (j.subscription === true && j.ownerChatId === job.ownerChatId && !j.enabled) {
        this.deps.jobs.enable(j.id);
      }
    }
    return { chatId: job.ownerChatId, access };
  }

  denySubscription(jobId: string): void {
    const job = this.deps.jobs.get(jobId);
    if (!job || job.subscription !== true) {
      throw new WebhookServiceError('not_found', `no subscription ${jobId}`);
    }
    this.deps.jobs.delete(jobId);
  }
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function asServiceError(err: unknown): Error {
  if (err instanceof WebhookServiceError) return err;
  if (err instanceof JobValidationError) {
    return new WebhookServiceError(
      /not found/.test(err.message) ? 'not_found' : 'invalid_input',
      err.message,
    );
  }
  return err as Error;
}
