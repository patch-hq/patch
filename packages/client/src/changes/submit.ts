import type { ChatForkRequestEvent } from '@patch/wire';
import { outbox } from '../delivery/outbox.js';
import { sendRefused, storageWorked } from '../lib/storageRefused.js';
import { changeFrames } from './frames.js';
import { answerId, answerLane, changeKinds, type ChangeBody, type ChangeName } from './kinds.js';

/**
 * Make a change. It is stored before this resolves, shows at once, survives the app being killed and is
 * sent in order when the link allows; nothing else is needed from the caller. Resolves with the change's
 * id, or rejects only when the device could not store it.
 */
export function submitChange<N extends ChangeName>(name: N, body: ChangeBody<N>): Promise<string> {
  const kind = changeKinds[name] as unknown as {
    lane(body: unknown): string;
    idOf?(body: unknown): string;
    replaces?: true;
    background?: true;
  };
  const localId = kind.idOf?.(body);
  return outbox.submit({
    name,
    lane: kind.lane(body),
    body,
    ...(localId !== undefined ? { localId } : {}),
    ...(kind.replaces ? { replaces: true } : {}),
    ...(kind.background ? { background: true } : {}),
  });
}

/** Make a change nobody waits on: if the device cannot even store it, say so. */
export function changeNow<N extends ChangeName>(name: N, body: ChangeBody<N>): void {
  submitChange(name, body).then(storageWorked, sendRefused);
}

/** The host echoed an answer: it is done, whichever surface sent it and whether or not this run was waiting on it. */
export function answerEchoed(chatId: string | undefined, requestId: string): void {
  if (changeFrames.echoed(requestId)) return;
  for (const approve of [true, false])
    outbox.ack(answerLane(chatId, requestId), answerId(requestId, approve));
}

/**
 * Fork the chat at an edited message. Each edit has an id of its own, so the same text edited in again is another
 * fork; the same edit still waiting in the outbox is the one already there, which is what a double press is.
 */
export function forkEdit(edit: Omit<ChatForkRequestEvent, 'localId'>): void {
  const key = JSON.stringify(edit);
  const waiting = outbox.list().some((e) => {
    if (e.kind !== 'change' || e.name !== 'chat.fork') return false;
    const { localId: _id, ...body } = e.body as ChatForkRequestEvent;
    return JSON.stringify(body) === key;
  });
  if (waiting) return;
  const localId = `fork-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  changeNow('chat.fork', { ...edit, localId });
}
