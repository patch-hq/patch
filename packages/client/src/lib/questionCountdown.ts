import { count } from '@patch/wire';
import { useNow } from './useNow.js';

/** How often the countdown ring redraws: often enough to read as movement, not as a clock. */
const COUNTDOWN_TICK_MS = 250;

export interface QuestionExpiry {
  at: number;
  windowMs: number;
  paused?: boolean;
}

export interface QuestionCountdownView {
  /** How much of the window is left, 0 to 1. */
  fraction: number;
  secondsLeft: number;
  totalSeconds: number;
  expired: boolean;
  paused: boolean;
  label: string;
}

/**
 * The remaining time of a question, counted to the host's deadline rather than from when the card
 * mounted. Paused holds a full window. Reaching zero resolves nothing: only the host does that.
 */
export function useQuestionCountdown(expiry: QuestionExpiry): QuestionCountdownView {
  const paused = expiry.paused === true;
  const now = useNow(!paused && Date.now() < expiry.at, COUNTDOWN_TICK_MS);
  const remainingMs = paused ? expiry.windowMs : Math.max(0, expiry.at - now);
  const secondsLeft = Math.ceil(remainingMs / 1000);
  const totalSeconds = Math.round(expiry.windowMs / 1000);
  const expired = remainingMs === 0;
  return {
    fraction: expiry.windowMs > 0 ? Math.min(1, remainingMs / expiry.windowMs) : 0,
    secondsLeft,
    totalSeconds,
    expired,
    paused,
    label: paused
      ? `timer paused while you are in this chat, ${totalSeconds} seconds to answer once you leave`
      : expired
        ? 'question expired'
        : `${count(secondsLeft, 'second')} left to answer`,
  };
}
