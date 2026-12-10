// The words every surface uses for a turn that did not finish (spec/12 § How a
// turn ends). Patch writes one short headline; what the provider said goes
// under Details, verbatim.

import type { ProviderError } from './events.js';

/** A turn's failure as the host stated it: `message` is Patch's words (empty for `turn_stopped`), `provider` the provider's own. */
export interface TurnFailure {
  /** The `chat.error` seq, to dedupe a redelivered failure. */
  seq: number;
  code: string;
  message: string;
  provider?: ProviderError | undefined;
}

/** The codes that say a turn itself failed; every other error is its own row. `sdk_error` is what a host without `provider` says. */
export function isTurnFailureCode(code: string): boolean {
  return code === 'sdk_error' || code === 'turn_stopped';
}

export interface TurnFailureView {
  headline: string;
  /** One quiet line under the headline. */
  note?: string;
  /** The provider's own words, unmodified. */
  details?: string;
}

/** `agent` is the provider's label for the chat's model (`providerLabelForModel`). */
export function turnFailureView(failure: Omit<TurnFailure, 'seq'>, agent: string): TurnFailureView {
  if (failure.code === 'turn_stopped') {
    return { headline: `${agent} stopped mid-reply`, note: 'The reply above may be incomplete.' };
  }
  const { provider } = failure;
  const text = provider?.text ?? failure.message;
  const stated = [provider?.status, provider?.type].filter((s) => s !== undefined).join(' · ');
  const details = [stated, text].filter((s) => s !== '').join('\n');
  return {
    headline: provider ? `${agent} returned an error` : 'The turn failed',
    ...(details === '' ? {} : { details }),
  };
}
