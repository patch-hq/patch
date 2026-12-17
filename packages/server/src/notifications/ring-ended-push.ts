// A ring that has ended (answered, declined or rung out) stops ringing on every phone
// (spec/09 § `patch_call`). A phone that rang from a push may have no live connection to
// hear the call's record on, so each is sent a silent data push naming the call.

import type { Logger } from 'pino';
import type { CallRecord } from '@patch/wire';

export interface RingEndedPushDeps {
  /** Every phone that can be pushed. */
  phones: () => { token: string }[];
  /** Send a data-only push (nothing shown) to these tokens. */
  sendData: (tokens: string[], data: Record<string, string>) => Promise<{ failed: string[] }>;
  logger: Pick<Logger, 'info' | 'warn'>;
}

/** The push's data: strings only, as FCM requires. */
export function ringEndedPushData(record: Pick<CallRecord, 'callId'>): Record<string, string> {
  return { kind: 'call_ended', callId: record.callId };
}

export function ringEndedPush(deps: RingEndedPushDeps): (record: CallRecord) => Promise<void> {
  return async (record) => {
    const tokens = [...new Set(deps.phones().map((p) => p.token))];
    if (tokens.length === 0) return;
    try {
      const { failed } = await deps.sendData(tokens, ringEndedPushData(record));
      deps.logger.info(
        { callId: record.callId, phones: tokens.length, failed: failed.length },
        'call: ring ended, phones told',
      );
    } catch (err) {
      deps.logger.warn(
        { callId: record.callId, err: (err as Error).message },
        'call: could not tell the phones the ring ended',
      );
    }
  };
}
