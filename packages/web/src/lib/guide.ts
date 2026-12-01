// Getting started: the few things worth setting up, and where each lives. One
// list feeds the sidebar card and its panel, so the two never disagree.

import { formatReset } from './usage.js';

export type GuideStepId = 'connect' | 'chat' | 'phone' | 'dictation' | 'machine';

export interface GuideStep {
  id: GuideStepId;
  title: string;
  /** The step's button. */
  action: string;
  /** Where the step is done; absent when `run` opens something instead. */
  to?: string;
}

/** What the user has already done, from live state. */
export interface GuideProgress {
  connected: boolean;
  /** Set when every connected account is out of usage, with when that ends. */
  limited?: { until: number | null } | null;
  hasChat: boolean;
  /** Signed in, but no online host has Claude Code to run a chat. */
  claudeCodeMissing?: boolean;
  /** A phone is paired to the account. */
  phonePaired?: boolean;
  /** More than one host is online. */
  hasOtherMachine?: boolean;
  /** Dictation can run on this device now (its engine's model, key or component is in place). */
  dictationReady?: boolean;
}

/** In the order the panel lists them. */
export const GUIDE_STEPS: readonly GuideStep[] = [
  { id: 'connect', title: 'Connect a provider', action: 'Connect', to: '/connect' },
  { id: 'chat', title: 'Start a chat in a folder', action: 'Start', to: '/chats/new' },
  { id: 'phone', title: 'Pair your phone', action: 'Pair', to: '/settings/devices' },
  { id: 'dictation', title: 'Set up dictation', action: 'Set up' },
  { id: 'machine', title: 'Add a computer or server', action: 'Add', to: '/settings/hosts' },
];

export function isGuideItemDone(id: GuideStepId, progress: GuideProgress): boolean {
  // Connected but out of usage is not ready: the step stays open.
  if (id === 'connect')
    return progress.connected && !progress.limited && !progress.claudeCodeMissing;
  if (id === 'chat') return progress.hasChat;
  if (id === 'phone') return progress.phonePaired === true;
  if (id === 'machine') return progress.hasOtherMachine === true;
  return progress.dictationReady === true;
}

/** What the connect step says when connected but not ready, honest about a spent account. */
export function connectDoneText(progress: GuideProgress): { title: string; line: string } {
  if (progress.claudeCodeMissing && !progress.limited) {
    return {
      title: 'Provider connected, but Claude Code is not ready',
      line: 'Patch is setting up Claude Code on this computer and will keep trying. Check Settings → Providers.',
    };
  }
  if (progress.limited) {
    const until =
      progress.limited.until === null ? '' : ` until ${formatReset(progress.limited.until)}`;
    return {
      title: 'Provider connected, but out of usage',
      line: `No usage left${until}. Messages wait until then. Add another account or provider to carry on.`,
    };
  }
  return {
    title: 'Provider connected',
    line: 'You can send messages. Add another account any time.',
  };
}

/** The title a step shows now: the honest limit wording replaces the connect step's. */
export function guideStepTitle(step: GuideStep, progress: GuideProgress): string {
  if (
    step.id === 'connect' &&
    progress.connected &&
    (progress.limited || progress.claudeCodeMissing)
  ) {
    return connectDoneText(progress).title;
  }
  return step.title;
}
