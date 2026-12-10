// The AI jobs Patch runs on its own (spec/02 § Automatic AI jobs): calls the
// user did not make by chatting or pressing a button, each of which spends
// tokens or money. The ones with a switch are listed in `AutoJobSettings`.

import { z } from 'zod';

/** The jobs that have a switch (Settings → Chats → Automatic AI jobs). */
export const AUTO_JOB_SWITCHES = ['title', 'toolRunLabels', 'sendBackSummary'] as const;
export const AutoJobSwitch = z.enum(AUTO_JOB_SWITCHES);
export type AutoJobSwitch = z.infer<typeof AutoJobSwitch>;

export const AutoJobSettings = z
  .object({
    /** A short title for a chat, once, after its first reply. */
    title: z.boolean(),
    /** A one-line label for each run of tool calls. */
    toolRunLabels: z.boolean(),
    /** A one-line summary when a side branch sends its conclusion back. */
    sendBackSummary: z.boolean(),
  })
  .strict();
export type AutoJobSettings = z.infer<typeof AutoJobSettings>;

/** Titles stay on; the rest spend only when switched on, except tool-run labels, which Tom keeps on. */
export const DEFAULT_AUTO_JOBS: AutoJobSettings = {
  title: true,
  toolRunLabels: true,
  sendBackSummary: false,
};

/** How each switched job is named on every screen. */
export const AUTO_JOB_LABEL: Record<AutoJobSwitch, string> = {
  title: 'Chat titles',
  toolRunLabels: 'Tool-run labels',
  sendBackSummary: 'Branch send-back summaries',
};

/** What each switched job does, said once for Settings. */
export const AUTO_JOB_HELP: Record<AutoJobSwitch, string> = {
  title: 'Name a chat from its first reply',
  toolRunLabels: 'Label each run of tool calls',
  sendBackSummary: 'Summarise a side branch when it sends its conclusion back',
};
