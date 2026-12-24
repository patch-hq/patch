import { errorCopy } from '@patch/wire';
import { platform } from '../platform.js';
import { outbox } from '../delivery/outbox.js';
import { changeFrames } from './frames.js';
import { answerLane, changeKinds, type ChangeBody, type ChangeName } from './kinds.js';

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
  };
  const localId = kind.idOf?.(body);
  return outbox.submit({
    name,
    lane: kind.lane(body),
    body,
    ...(localId !== undefined ? { localId } : {}),
    ...(kind.replaces ? { replaces: true } : {}),
  });
}

/** Make a change nobody waits on: if the device cannot even store it, say so. */
export function changeNow<N extends ChangeName>(name: N, body: ChangeBody<N>): void {
  submitChange(name, body).catch((e: unknown) =>
    platform().toast.error(errorCopy.failed('send'), { detail: e as Error }),
  );
}

/** The host echoed an answer: it is done, whichever surface sent it and whether or not this run was waiting on it. */
export function answerEchoed(chatId: string | undefined, requestId: string): void {
  if (!changeFrames.echoed(requestId)) outbox.ack(answerLane(chatId, requestId), requestId);
}
