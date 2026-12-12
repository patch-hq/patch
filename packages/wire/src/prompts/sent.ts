// Which providers get a prompt (BUILD-PLAN § 1, "Provider marks"). The marks are derived from the
// provider table, never typed by hand, so a new provider cannot silently get or miss a prompt.

import { PROVIDERS, type ProviderId } from '../providers.js';
import type { PromptSentTo } from './types.js';

const ids = (keep: (p: (typeof PROVIDERS)[number]) => boolean): readonly ProviderId[] =>
  PROVIDERS.filter(keep).map((p) => p.id);

/** Text that rides on a turn or a one-shot: every provider reads it. */
export const sentToAll = (condition?: string): PromptSentTo => ({
  providers: ids(() => true),
  ...(condition === undefined ? {} : { condition }),
});

/** Text appended to the agent's system prompt: only providers that take one (`systemPrompt`). */
export const sentToSystemPrompt = (condition?: string): PromptSentTo => ({
  providers: ids((p) => p.capabilities.systemPrompt),
  ...(condition === undefined ? {} : { condition }),
});

/**
 * The goal judge: a one-shot on Claude's small-job model, or on the chat's own model for Codex and
 * endpoint models. It is skipped for ACP agents, which have no one-shot route.
 */
export const sentToJudge = (condition?: string): PromptSentTo => ({
  providers: ids((p) => p.id !== 'acp'),
  ...(condition === undefined ? {} : { condition }),
});
