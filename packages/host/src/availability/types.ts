// The questions availability answers, and the shapes of the answers.

import type { TurnLimit } from '@patch/wire';

/** Why a model cannot run yet. */
export type WaitReason =
  /** Every account the chat may use is spent, capped or needs a person. `limit` is what surfaces show. */
  | { kind: 'limit'; text: string; limit: TurnLimit; needsPerson: boolean; capped: boolean }
  /** Signed out, or the credential was refused: waits for a sign-in. `text` is what the UI shows. */
  | { kind: 'signedOut'; backend: string; text: string; accountId?: string }
  /** The host has no network: waits for the link. */
  | { kind: 'network' }
  /** The provider is erroring or unreachable while the link is up: waits out a backoff. */
  | {
      kind: 'outage';
      provider: string;
      /** The provider is the Patch server, which has not handed over a credential. */
      server?: true;
      attempt: number;
      retryAt: number;
      unreachable: boolean;
      text: string;
    }
  /** The host is in a dark wake, since this instant. */
  | { kind: 'darkWake'; since: number };

export type RunAnswer =
  | { kind: 'go'; accountId: string | undefined }
  /** `until` is when the owner of this fact will say again (a reset, a backoff); absent when only an event can change it. */
  | { kind: 'wait'; reason: WaitReason; until?: number }
  | { kind: 'never'; error: { code: string; message: string } };

export type WaitAnswer = Extract<RunAnswer, { kind: 'wait' }>;

export interface RunRequest {
  chatId: string;
  track?: string;
  model: string | undefined;
  /** The chat's working folder. */
  folder: string;
  /** The chat is locked to this account: it is the only candidate. */
  pinnedAccountId?: string;
  /** The account the chat's live session is on, put first under a spreading strategy. */
  preferredAccountId?: string;
}
