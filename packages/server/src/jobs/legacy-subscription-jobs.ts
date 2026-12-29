// LEGACY, until the hosts and apps in use read subscriptions from `/api/webhook-subscriptions`.
// A chat's subscription or watch used to be a job; installed hosts still create, list and delete
// them as one, and older apps read them out of the jobs list. This shows the records to them in
// that shape and takes their writes. Delete this file, and the one place `areas/jobs.ts` wraps the
// store in it, when the minimum host protocol and the app versions in use have moved on.

import type { Job, JobCreateBody, JobPatchBody, JobsInterface } from './types.js';
import type { AddressBook } from './webhook/addresses.js';
import type { Subscription } from './webhook/subscriptions.js';

function asJob(s: Subscription): Job {
  return {
    id: s.id,
    name: s.line,
    enabled: true,
    trigger: {
      type: 'webhook',
      ...(s.group !== undefined ? { group: s.group } : { address: s.address }),
    },
    filter: s.filter,
    action: { type: 'message', chatId: s.chatId, prompt: s.line, includePayload: true },
    ownerChatId: s.chatId,
    subscription: true,
    ...(s.expiresAt !== undefined ? { expiresAt: s.expiresAt } : {}),
    ...(s.outsideAccess !== undefined ? { outsideAccess: s.outsideAccess } : {}),
    ...(s.restricted ? { restricted: s.restricted } : {}),
    createdAt: s.createdAt,
    updatedAt: s.createdAt,
  } as Job;
}

export function withSubscriptionJobs<T extends JobsInterface & AddressBook>(store: T): T {
  const sub = (id: string): Subscription | undefined => store.subscriptions.get(id);
  const overrides: Partial<JobsInterface> = {
    list: () => [...store.list(), ...store.subscriptions.list().map(asJob)],
    get: (id) => {
      const s = sub(id);
      return s ? asJob(s) : store.get(id);
    },
    create: (body: JobCreateBody, by) =>
      body.ownerChatId === undefined
        ? store.create(body, by)
        : asJob(
            store.subscribe(
              body.ownerChatId,
              body.trigger,
              {
                filter: body.filter ?? null,
                line: body.name,
                expiresAt: body.expiresAt,
                restricted: body.restricted,
              },
              by,
            ),
          ),
    patch: (id, body: JobPatchBody, by) => {
      const s = sub(id);
      if (!s) return store.patch(id, body, by);
      return asJob(
        store.resubscribe(
          s,
          {
            ...(typeof body.filter === 'string' ? { filter: body.filter } : {}),
            ...(body.name !== undefined ? { line: body.name } : {}),
            restricted: body.restricted,
          },
          by,
        ),
      );
    },
    delete: (id) => (sub(id) ? store.unsubscribe(id) : store.delete(id)),
    enable: (id) => {
      const s = sub(id);
      return s ? asJob(s) : store.enable(id);
    },
    disable: (id) => {
      const s = sub(id);
      return s ? asJob(s) : store.disable(id);
    },
  };
  return new Proxy(store, {
    get: (target, key) => {
      if (key in overrides) return overrides[key as keyof JobsInterface];
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
