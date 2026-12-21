import { outbox } from '../delivery/outbox.js';
import { changeKinds, type ChangeBody, type ChangeName } from './kinds.js';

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
