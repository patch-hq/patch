// How the calling host reads the answer to a cross-host `patch_peek` / `patch_history` / `patch_send_to` and
// the other tools that reach a chat through the server (spec/03 § Cross-chat tools). The asking and waiting is
// `ServerAsks`; the calls are in `link/remoteHost.ts`.
//
// NO FALLBACK. Every outcome is either the real answer or a loud error naming what failed: a chatId on another
// host that `patch_list_chats` just named must not read as `chat_not_found`.

import type { ApprovalRequired, Refusal as Refused } from '@patch/wire/access';
import { accessOf, throwIfNotAllowed } from './permission/asking.js';

/** How long the calling host waits for the owning host's answer. */
export const REMOTE_RELAY_TIMEOUT_MS = 15_000;

/** A cross-host relay the owning host refused, or never answered. */
export class RemoteRelayError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RemoteRelayError';
  }
}

/** The part of an answer that says whether the owning host did what it was asked. */
export interface Relayed {
  ok: boolean;
  error?: { code: string; message: string };
  access?: ApprovalRequired | Refused;
}

/** Returns `answer`, or throws what the owning host refused with. */
export function throwIfRefused(answer: Relayed, refusedWithoutReason: string): void {
  if (answer.ok) return;
  throwIfNotAllowed(accessOf(answer));
  throw new RemoteRelayError(
    answer.error?.code ?? 'sdk_error',
    answer.error?.message ?? refusedWithoutReason,
  );
}
