import { useEffect, useRef } from 'react';
import { laneOf, type ChangeEntry } from '@patch/outbox';
import { outbox } from '../delivery/outbox.js';
import { useLaneChanges } from '../changes/hooks.js';
import type { ChangeName } from '../changes/kinds.js';
import { usePendingConfirm } from './usePendingConfirm.js';

/**
 * A chat setting (model, effort, account, approval mode) the person picked. While the change is in the outbox the
 * outbox owns the fact: the control reads the pick and says it is pending, however long it waits for a link and
 * wherever the person has been since. Once the server has taken it, only the gap to the host's `chat.state` is
 * timed. A change that ends not sent reads the chat's own value; the line above the composer says why.
 * The press itself is just `changeNow(name, body)`.
 */
export function usePendingSetting<T>({
  chatId,
  name,
  valueOf,
  settled,
  timeoutMs,
  onFail,
}: {
  chatId: string;
  name: ChangeName;
  valueOf(body: never): T;
  /** Whether the host's own state already holds the value. */
  settled(value: T): boolean;
  timeoutMs: number;
  onFail?(value: T): void;
}) {
  const confirm = usePendingConfirm<T>({ settled, timeoutMs, ...(onFail ? { onFail } : {}) });
  const lane = useLaneChanges(chatId);
  // A lane sends in order, so a pick behind a change that is not sent waits for the person to deal with that one:
  // it reads the chat's own value, and the line above the composer names the one in the way.
  const blocked = lane.findIndex((c) => c.phase === 'notSent' && laneOf(c.entry) === chatId);
  const waiting = lane
    .filter(
      (c, i): c is typeof c & { entry: ChangeEntry } =>
        c.entry.kind === 'change' &&
        c.entry.name === name &&
        c.phase !== 'notSent' &&
        (blocked === -1 || i < blocked),
    )
    .at(-1)?.entry;
  const waitingValue = waiting ? valueOf(waiting.body as never) : undefined;

  const last = useRef<{ localId: string; value: T } | null>(null);
  last.current = waiting ? { localId: waiting.localId, value: waitingValue as T } : last.current;
  const valueOfRef = useRef(valueOf);
  valueOfRef.current = valueOf;
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  useEffect(
    () =>
      outbox.subscribe((c) => {
        if (
          c.type === 'upsert' &&
          c.entry.kind === 'change' &&
          c.entry.lane === chatId &&
          c.entry.name === name
        ) {
          last.current = {
            localId: c.entry.localId,
            value: valueOfRef.current(c.entry.body as never),
          };
          return;
        }
        if (c.type !== 'remove' || c.lane !== chatId || last.current?.localId !== c.localId) return;
        const { value } = last.current;
        last.current = null;
        if (c.delivered) confirmRef.current.request(value);
      }),
    [chatId, name],
  );

  // A host that already reads the pick has nothing left to confirm, whatever the outbox still holds.
  const outboxHolds = waiting !== undefined && !settled(waitingValue as T);
  return {
    pending: outboxHolds || confirm.pending,
    shown: (current: T): T => (outboxHolds ? (waitingValue as T) : confirm.shown(current)),
    /** The host said so by an event, not by a state `settled` can read. */
    observed: confirm.observed,
    clear: confirm.clear,
  };
}
