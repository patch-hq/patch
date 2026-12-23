// What a webhook is for the people and chats that manage them: create, rotate
// and delete addresses, read the log, and a chat's subscriptions. One
// implementation under both the REST routes (the user) and the host bridge
// (a chat's tools), so the rules cannot differ between them. A chat's call
// carries its id and is checked against the access list; the user's does not.

import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';
import {
  KEEP_OLD_FOR_MS,
  replayOf,
  webhookPreset,
  type KeepOldFor,
  type WebhookAccess,
  type WebhookAddressCreate,
  type WebhookAddressView,
  type WebhookCheck,
  type WebhookGroupView,
  type WebhookHandshake,
  type WebhookLast,
  type WebhookRequest,
  type WebhookRequestPage,
  type WebhookRequestQuery,
  type WebhookSubscription,
} from '@patch/wire/jobs';
import type { JobsInterface } from '../types.js';
import { JobValidationError } from '../validate.js';
import type { AddressBook, ChangedBy } from './addresses.js';
import type { AccessStore } from './access.js';
import type { Subscription } from './subscriptions.js';
import { RequestQueryError, type RequestLog } from './requests.js';

export type ServiceErrorCode = 'not_found' | 'invalid_input' | 'forbidden' | 'conflict';

/**
 * The signature a rejected request should have carried would let whoever reads it sign that request,
 * so only a person is shown it.
 */
function withoutSignature<R extends { signature?: unknown }>({ signature: _sig, ...rest }: R): R {
  return rest as R;
}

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

/** The check a tool's "bearer" sender means; "none" is `NONE_CHECK`, and "other" brings its own. */
export const BEARER_CHECK: WebhookCheck = {
  type: 'token',
  from: { in: 'header', name: 'authorization' },
  prefix: 'Bearer ',
};
export const NONE_CHECK: WebhookCheck = { type: 'none' };

export type Target = { kind: 'webhook'; id: string } | { kind: 'group'; id: string };

export interface WebhookServiceDeps {
  jobs: JobsInterface & AddressBook;
  requests: RequestLog;
  access: AccessStore;
  /** The latest request an address received and the latest it turned away. */
  last: (addressId: string) => WebhookLast;
  /**
   * Says something to a chat, by the path a subscription's own message takes.
   * A chat that cannot be reached is the notifier's to log; it must not undo what was done.
   */
  notifyChat: (chatId: string, text: string) => void;
  nowMs?: () => number;
  /** Test hook. */
  secret?: () => string;
  idGenerator?: () => string;
}

/** A webhook as a chat's tools see it. */
export interface WebhookInfo {
  id: string;
  name: string;
  /** The preset's label, `bearer`, `none` or `other`. */
  sender: string;
  /** `/api/webhooks/<id>`: the server's address goes in front. */
  path: string;
  groups: { id: string; name: string }[];
  requestsToday: number;
  /** How a request proves it is genuine. */
  check: WebhookCheck;
  handshake?: WebhookHandshake;
  /** Until when the handshake may set the secret, while that window is open. */
  handshakeUntil?: string;
  /** Whether a delivery sent again is told from a new one (`replayOf`). */
  replay: 'remembered' | 'undetectable';
  /** The latest request turned away, and why. The signatures compared come only with the secrets. */
  lastRejection?: {
    at: number;
    code: string;
    field?: string;
    signature?: { received: string; expected: string; signedText: string };
  };
  /** Only when secrets are asked for: the secret, and the one before it while it is still accepted. */
  secret?: string;
  previousSecret?: { secret: string; until: string };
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

  senderLabel(a: WebhookAddressView): string {
    if (a.preset) return webhookPreset(a.preset)?.label ?? a.preset;
    if (a.check.type === 'none') return 'none';
    if (a.check.type === 'token' && a.check.from.name === 'authorization') return 'bearer';
    return 'other';
  }

  /** The webhook as a chat sees it; `withSecrets` is only for a chat with access. */
  describe(a: WebhookAddressView, withSecrets: boolean): WebhookInfo {
    const groups = (a.groups ?? []).flatMap((id) => {
      const g = this.deps.jobs.getGroup(id);
      return g ? [{ id, name: g.name }] : [];
    });
    const rejected = this.deps.last(a.id).rejected;
    const jobs = [
      ...this.deps.jobs.jobsOnAddress(a.id),
      ...(a.groups ?? []).flatMap((g) => this.deps.jobs.jobsOnGroup(g)),
    ];
    const subs = this.deps.jobs.subscriptions.onAddress(a.id, a.groups);
    return {
      id: a.id,
      name: a.name,
      sender: this.senderLabel(a),
      path: `/api/webhooks/${a.id}`,
      groups,
      requestsToday: this.deps.requests.countSince(a.id, startOfDay(this.nowMs())),
      check: a.check,
      ...(a.handshake ? { handshake: a.handshake } : {}),
      ...(a.handshakeUntil !== undefined && a.handshakeUntil > this.nowMs()
        ? { handshakeUntil: new Date(a.handshakeUntil).toISOString() }
        : {}),
      replay: replayOf(a.check),
      ...(rejected?.rejected
        ? {
            lastRejection: {
              at: rejected.at,
              code: rejected.rejected.code,
              ...(rejected.rejected.field !== undefined ? { field: rejected.rejected.field } : {}),
              ...(withSecrets && rejected.signature ? { signature: rejected.signature } : {}),
            },
          }
        : {}),
      ...(withSecrets && a.secret !== undefined ? { secret: a.secret } : {}),
      ...(withSecrets && a.previousSecret && a.previousSecret.until > this.nowMs()
        ? {
            previousSecret: {
              secret: a.previousSecret.secret,
              until: new Date(a.previousSecret.until).toISOString(),
            },
          }
        : {}),
      listeners: {
        jobs: jobs.map((j) => ({ id: j.id, name: j.name })),
        chats: [...new Set(subs.map((x) => x.chatId))],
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
  createAddress(
    body: WebhookAddressCreate,
    by: ChangedBy = { person: false },
  ): { address: WebhookAddressView; secret?: string } {
    const { check, preset, handshake: presetHandshake } = this.checkFor(body);
    const handshake = body.handshake ?? presetHandshake;
    if (body.handshake !== undefined && body.check === undefined) {
      throw new WebhookServiceError('invalid_input', '`handshake` goes with `check`');
    }
    if (body.secret !== undefined && check.type === 'none') {
      throw new WebhookServiceError('invalid_input', 'a webhook with no check has no secret');
    }
    const secret =
      body.secret ??
      (check.type === 'none' || handshake?.type === 'saveSecret' ? undefined : this.makeSecret());
    try {
      const address = this.deps.jobs.createStandaloneAddress(
        {
          id: `a_${(this.deps.idGenerator ?? ulid)()}`,
          name: body.name.trim(),
          ...(preset !== undefined ? { preset } : {}),
          ...(secret !== undefined ? { secret } : {}),
          check,
          ...(handshake ? { handshake } : {}),
          ...(body.groups ? { groups: body.groups } : {}),
        },
        by,
      );
      return { address, ...(secret !== undefined ? { secret } : {}) };
    } catch (err) {
      throw asServiceError(err);
    }
  }

  /**
   * Sender in a tool's words: a preset id or label, `bearer`, `none`, or `other`
   * (which is whatever `check` says, and so needs one).
   */
  senderToCheck(
    sender: string,
    check?: WebhookCheck,
  ): {
    preset?: string;
    bearer?: true;
    check?: WebhookCheck;
  } {
    const s = sender.trim().toLowerCase();
    if (s === 'other') {
      if (!check) {
        throw new WebhookServiceError(
          'invalid_input',
          'sender "other" needs `check`: how a request proves it is genuine',
        );
      }
      return { check };
    }
    if (check !== undefined) {
      throw new WebhookServiceError('invalid_input', '`check` goes only with sender "other"');
    }
    if (s === 'bearer') return { bearer: true };
    if (s === 'none') return { check: NONE_CHECK };
    const preset = webhookPreset(s.replace(/[\s_-]/g, ''));
    if (!preset) {
      throw new WebhookServiceError(
        'invalid_input',
        `unknown sender "${sender}": use a preset such as GitHub or Stripe, "bearer", "none" or "other"`,
      );
    }
    return { preset: preset.id };
  }

  /** A new secret; the old one keeps working for `keepOldFor`. Returns the new secret. */
  rotate(
    id: string,
    keepOldFor: KeepOldFor = 'none',
    by: ChangedBy = { person: false },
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
        by,
      );
      return { address, secret };
    } catch (err) {
      throw asServiceError(err);
    }
  }

  /** Drop the secret and let the sender's handshake set it again, for a while from now. */
  armHandshake(id: string): WebhookAddressView {
    const current = this.resolveAddress(id);
    try {
      return this.deps.jobs.armHandshake(current.id);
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
  setAddressGroups(
    id: string,
    groupIds: string[],
    by: ChangedBy = { person: false },
  ): WebhookAddressView {
    const a = this.resolveAddress(id);
    const want = new Set(groupIds);
    const have = new Set(a.groups ?? []);
    try {
      for (const g of want) if (!have.has(g)) this.deps.jobs.addToGroup(g, [a.id], by);
      for (const g of have) if (!want.has(g)) this.deps.jobs.removeFromGroup(g, [a.id]);
    } catch (err) {
      throw asServiceError(err);
    }
    return this.resolveAddress(a.id);
  }

  deleteAddress(id: string): { endedSubscriptions: { id: string; chatId: string }[] } {
    const current = this.resolveAddress(id);
    const listeners = this.deps.jobs.subscriptions.onAddress(current.id);
    try {
      this.deps.jobs.deleteAddress(current.id);
    } catch (err) {
      throw asServiceError(err);
    }
    this.deps.requests.removeAddress(current.id);
    return this.tellEnded(listeners, `the webhook "${current.name}" was deleted`);
  }

  /** Tells each chat that lost a subscription or watch which one, and why; returns who was told. */
  private tellEnded(
    listeners: Subscription[],
    why: string,
  ): { endedSubscriptions: { id: string; chatId: string }[] } {
    for (const s of listeners) {
      const kind = s.expiresAt === undefined ? 'subscription' : 'watch';
      this.deps.notifyChat(s.chatId, `Your ${kind} "${s.line}" has ended: ${why}.`);
    }
    return { endedSubscriptions: listeners.map((s) => ({ id: s.id, chatId: s.chatId })) };
  }

  // ---- groups -------------------------------------------------------------

  deleteGroup(ref: string): { endedSubscriptions: { id: string; chatId: string }[] } {
    const g = this.resolveGroup(ref);
    const listeners = this.deps.jobs.subscriptions.onGroup(g.id);
    try {
      this.deps.jobs.deleteGroup(g.id);
    } catch (err) {
      throw asServiceError(err);
    }
    return this.tellEnded(listeners, `the group "${g.name}" was deleted`);
  }

  // ---- the request log ----------------------------------------------------

  async requestsOfAddress(
    ref: string,
    query: WebhookRequestQuery,
    by: ChangedBy = { person: false },
  ): Promise<WebhookRequestPage> {
    const a = this.resolveAddress(ref);
    return this.readLog([a], query, by);
  }

  async requestsOfGroup(
    ref: string,
    query: WebhookRequestQuery,
    by: ChangedBy = { person: false },
  ): Promise<WebhookRequestPage> {
    const g = this.resolveGroup(ref);
    const addresses = this.deps.jobs.listAddresses().filter((a) => a.groups?.includes(g.id));
    return this.readLog(addresses, query, by);
  }

  private async readLog(
    addresses: WebhookAddressView[],
    query: WebhookRequestQuery,
    by: ChangedBy,
  ): Promise<WebhookRequestPage> {
    try {
      const page = await this.deps.requests.read(addresses, query);
      return by.person ? page : { ...page, requests: page.requests.map(withoutSignature) };
    } catch (err) {
      if (err instanceof RequestQueryError)
        throw new WebhookServiceError('invalid_input', err.message);
      throw err;
    }
  }

  getRequest(id: string, by: ChangedBy = { person: false }): WebhookRequest {
    const found = this.deps.requests.get(id);
    if (!found) throw new WebhookServiceError('not_found', `no request ${id}`);
    const r = by.person ? found : withoutSignature(found);
    const a = this.deps.jobs.getAddress(r.addressId);
    return a ? { ...r, addressName: a.name } : r;
  }

  // ---- subscriptions (spec/08 § Subscriptions) -----------------------------

  private subscriptionOf(chatId: string, id: string): Subscription {
    const sub = this.deps.jobs.subscriptions.get(id);
    // Another chat's subscription is reported as missing, the same as one that is not there.
    if (!sub || sub.chatId !== chatId) {
      throw new WebhookServiceError('not_found', `no subscription ${id} in this chat`);
    }
    return sub;
  }

  /** What a subscription listens on, as the webhook or group itself. */
  private targetOf(
    sub: Subscription,
  ): { webhook: { id: string; name: string } } | { group: { id: string; name: string } } | null {
    const group = sub.group ? this.deps.jobs.getGroup(sub.group) : null;
    if (group) return { group: { id: group.id, name: group.name } };
    const address = sub.address ? this.deps.jobs.getAddress(sub.address) : null;
    return address ? { webhook: { id: address.id, name: address.name } } : null;
  }

  viewSubscription(sub: Subscription): WebhookSubscription {
    return {
      id: sub.id,
      description: sub.line,
      filter: sub.filter,
      ...this.targetOf(sub),
      // Held until the user allows the chat; nothing is delivered meanwhile.
      pending: !this.allows(sub.chatId),
    };
  }

  /** A subscription for `chatId`. Without access it waits, and `pending` says the user is to be asked. */
  subscribe(
    chatId: string,
    target: Target,
    filter: string,
    description: string,
  ): { subscription: WebhookSubscription; pending: boolean; target: { id: string; name: string } } {
    const resolved =
      target.kind === 'webhook' ? this.resolveAddress(target.id) : this.resolveGroup(target.id);
    let sub: Subscription;
    try {
      sub = this.deps.jobs.subscribe(
        chatId,
        { type: 'webhook', [target.kind === 'webhook' ? 'address' : 'group']: resolved.id },
        { filter, line: description },
      );
    } catch (err) {
      throw asServiceError(err);
    }
    return {
      subscription: this.viewSubscription(sub),
      pending: !this.allows(chatId),
      target: { id: resolved.id, name: resolved.name },
    };
  }

  updateSubscription(
    chatId: string,
    id: string,
    change: { filter?: string | undefined; description?: string | undefined },
  ): WebhookSubscription {
    const sub = this.subscriptionOf(chatId, id);
    try {
      return this.viewSubscription(
        this.deps.jobs.resubscribe(sub, {
          ...(change.filter !== undefined ? { filter: change.filter } : {}),
          ...(change.description !== undefined ? { line: change.description } : {}),
        }),
      );
    } catch (err) {
      throw asServiceError(err);
    }
  }

  subscriptions(chatId: string): WebhookSubscription[] {
    return this.deps.jobs.subscriptions.ofChat(chatId).map((s) => this.viewSubscription(s));
  }

  unsubscribe(chatId: string, id: string): void {
    this.deps.jobs.unsubscribe(this.subscriptionOf(chatId, id).id);
  }

  /** Where a subscription's Allow card stands. `gone` is a subscription that was denied or has ended. */
  subscriptionState(id: string): { state: 'pending' | 'allowed' | 'gone'; chatId?: string } {
    const sub = this.deps.jobs.subscriptions.get(id);
    if (!sub) return { state: 'gone' };
    return { state: this.allows(sub.chatId) ? 'allowed' : 'pending', chatId: sub.chatId };
  }

  /** The user allows the chat: it joins the list, and what it was waiting on starts to be delivered. */
  allowSubscription(id: string): { chatId: string; access: WebhookAccess } {
    const sub = this.deps.jobs.subscriptions.get(id);
    if (!sub) throw new WebhookServiceError('not_found', `no subscription ${id}`);
    const waiting = this.allows(sub.chatId) ? [] : this.deps.jobs.subscriptions.ofChat(sub.chatId);
    const access = this.deps.access.allow(sub.chatId);
    // Every subscription this chat was waiting on is on with it, not only the one answered.
    for (const s of waiting) {
      this.deps.notifyChat(
        sub.chatId,
        `Your subscription "${s.line}" to ${this.targetWords(s)} is now on: the user allowed this chat to use webhooks.`,
      );
    }
    return { chatId: sub.chatId, access };
  }

  denySubscription(id: string): void {
    const sub = this.deps.jobs.subscriptions.get(id);
    if (!sub) throw new WebhookServiceError('not_found', `no subscription ${id}`);
    const target = this.targetWords(sub);
    this.deps.jobs.unsubscribe(id);
    this.deps.notifyChat(
      sub.chatId,
      `Your subscription "${sub.line}" to ${target} was removed: the user did not allow this chat to subscribe.`,
    );
  }

  /** What a subscription listens to, in words: `the webhook "Phone"` or `the group "Personal"`. */
  private targetWords(sub: Subscription): string {
    const t = this.targetOf(sub);
    if (t === null) return 'a webhook';
    return 'group' in t ? `the group "${t.group.name}"` : `the webhook "${t.webhook.name}"`;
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
