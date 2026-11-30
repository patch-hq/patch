// A call's spend guards (spec/07 § Spend guards). Calls have no length limit, so
// two things watch what a call costs: a warning each time the cost passes a
// multiple of the account's warning amount, and an optional shut-off that ends
// the call at a chosen cost, with a spoken heads-up about a minute before.
// One watcher for every provider: it reads the running cost the heartbeat shows.

import {
  AUTO_STOP_HEADS_UP_MS,
  costMultiple,
  formatUsd,
  type LiveCallCost,
} from '@patch/wire/audio';

export interface CostLimits {
  /** The cost, in US dollars, at which the bar warns, and again at each multiple. */
  warnUsd: number;
  /** Absent: the call is never ended for its cost. */
  autoStopUsd?: number;
}

export interface CostGuardDeps {
  cost: () => LiveCallCost;
  /** Read on every check, so a change in Settings applies to a call that is running. */
  limits: () => CostLimits;
  /** The cost passed a multiple of the warning amount. */
  warn: (w: { usd: number; passedUsd?: number; endsAtUsd?: number }) => void;
  /** Something for the voice to say (the heads-up before a shut-off). */
  say: (text: string) => void;
  /** The cost reached the shut-off: end the call. */
  stop: (usd: number, limitUsd: number) => void;
  intervalMs?: number;
  now?: () => number;
}

export interface CostGuard {
  stop(): void;
}

/** The trailing span the spend rate is read over. */
const RATE_WINDOW_MS = 60_000;

/** The heads-up the voice is given: the call ends by itself, and why. */
export function headsUpText(limitUsd: number): string {
  return (
    `The call will end by itself in about a minute: it reaches its cost limit of ${formatUsd(limitUsd)}. ` +
    'Tell the user in one short sentence.'
  );
}

/** The sentence the call bar and the chat carry when a call is ended at its cost limit. */
export function costLimitMessage(limitUsd: number): string {
  return `The call ended at its cost limit of ${formatUsd(limitUsd)}. Change it in Settings → Voice calls.`;
}

export function startCostGuard(deps: CostGuardDeps): CostGuard {
  const now = deps.now ?? Date.now;
  const samples: Array<{ at: number; usd: number }> = [];
  let warnedMultiple = 0;
  let headsUpGiven = false;
  let finished = false;

  const check = (): void => {
    if (finished) return;
    const usd = deps.cost().usd;
    // A model with no price cannot be guarded; the bar already says `cost unknown`.
    if (usd === null) return;
    const at = now();
    samples.push({ at, usd });
    while (samples.length > 1 && at - samples[0]!.at > RATE_WINDOW_MS) samples.shift();

    const { warnUsd, autoStopUsd } = deps.limits();
    if (autoStopUsd !== undefined && usd >= autoStopUsd) {
      finished = true;
      deps.stop(usd, autoStopUsd);
      return;
    }
    const first = samples[0]!;
    const rate = at > first.at ? (usd - first.usd) / (at - first.at) : 0;
    const endsSoon =
      autoStopUsd !== undefined && rate > 0 && usd + rate * AUTO_STOP_HEADS_UP_MS >= autoStopUsd;
    const multiple = costMultiple(usd, warnUsd);
    const crossed = multiple > warnedMultiple;
    if (crossed) warnedMultiple = multiple;
    const headsUp = endsSoon && !headsUpGiven;
    if (headsUp) {
      headsUpGiven = true;
      deps.say(headsUpText(autoStopUsd));
    }
    // The bar says it too, for a call whose sound is off.
    if (crossed || headsUp) {
      deps.warn({
        usd,
        ...(crossed ? { passedUsd: multiple * warnUsd } : {}),
        ...(headsUp ? { endsAtUsd: autoStopUsd } : {}),
      });
    }
  };

  const timer = setInterval(check, deps.intervalMs ?? 1000);
  timer.unref();
  return {
    stop() {
      finished = true;
      clearInterval(timer);
    },
  };
}
