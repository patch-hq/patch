// The AI jobs Patch runs on its own (spec/02 § Automatic AI jobs): calls the
// user did not make by chatting or pressing a button, each of which spends
// tokens or money. A job with a switch is listed in `AutoJobSettings`; the
// goal checker and paid speech are counted in Usage but have no switch of
// their own (a goal is the user's own request; spoken alerts follow `reach`).

import { z } from 'zod';
import { plural } from './plural.js';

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

/** Every job counted in Settings → Usage: the switched ones, the goal checker and paid speech. */
export const AUTO_JOB_USAGE_IDS = [...AUTO_JOB_SWITCHES, 'goalCheck', 'paidSpeech'] as const;
export const AutoJobUsageId = z.enum(AUTO_JOB_USAGE_IDS);
export type AutoJobUsageId = z.infer<typeof AutoJobUsageId>;

/** How each job is named on every screen. */
export const AUTO_JOB_LABEL: Record<AutoJobUsageId, string> = {
  title: 'Chat titles',
  toolRunLabels: 'Tool-run labels',
  sendBackSummary: 'Branch send-back summaries',
  goalCheck: 'Goal checker',
  paidSpeech: 'Paid speech (alerts, read-aloud, speakers)',
};

/** What each switched job does, said once for Settings. */
export const AUTO_JOB_HELP: Record<AutoJobSwitch, string> = {
  title: 'Name a chat from its first reply',
  toolRunLabels: 'Label each run of tool calls',
  sendBackSummary: 'Summarise a side branch when it sends its conclusion back',
};

/** `subscription`: a signed-in account, counted in tokens. `api`: an API key or Bedrock, counted in dollars. */
export const AutoJobBilling = z.enum(['subscription', 'api']);
export type AutoJobBilling = z.infer<typeof AutoJobBilling>;

/** One job's use on one host, per billing: this calendar month (UTC) and in all. */
export const AutoJobUsageRow = z
  .object({
    job: AutoJobUsageId,
    billing: AutoJobBilling,
    monthRuns: z.number().int().nonnegative(),
    allRuns: z.number().int().nonnegative(),
    monthFailed: z.number().int().nonnegative(),
    allFailed: z.number().int().nonnegative(),
    /** Tokens the provider reported; 0 when it reported none (paid speech counts characters instead). */
    monthTokens: z.number().int().nonnegative(),
    allTokens: z.number().int().nonnegative(),
    /** Dollars, only for `api` billing; null when the provider reported no cost. */
    monthUsd: z.number().nonnegative().nullable(),
    allUsd: z.number().nonnegative().nullable(),
  })
  .strict();
export type AutoJobUsageRow = z.infer<typeof AutoJobUsageRow>;

/** Sum rows from several hosts into one row per job and billing. */
export function sumAutoJobUsage(hosts: readonly (readonly AutoJobUsageRow[])[]): AutoJobUsageRow[] {
  const byKey = new Map<string, AutoJobUsageRow>();
  const add = (a: number | null, b: number | null): number | null =>
    a === null && b === null ? null : (a ?? 0) + (b ?? 0);
  for (const rows of hosts) {
    for (const r of rows) {
      const key = `${r.job}:${r.billing}`;
      const t = byKey.get(key);
      byKey.set(
        key,
        t === undefined
          ? { ...r }
          : {
              job: r.job,
              billing: r.billing,
              monthRuns: t.monthRuns + r.monthRuns,
              allRuns: t.allRuns + r.allRuns,
              monthFailed: t.monthFailed + r.monthFailed,
              allFailed: t.allFailed + r.allFailed,
              monthTokens: t.monthTokens + r.monthTokens,
              allTokens: t.allTokens + r.allTokens,
              monthUsd: add(t.monthUsd, r.monthUsd),
              allUsd: add(t.allUsd, r.allUsd),
            },
      );
    }
  }
  const order = (j: AutoJobUsageId): number => AUTO_JOB_USAGE_IDS.indexOf(j);
  return [...byKey.values()].sort(
    (a, b) => order(a.job) - order(b.job) || a.billing.localeCompare(b.billing),
  );
}

export interface AutoJobUsageLine {
  job: AutoJobUsageId;
  label: string;
  /** This calendar month, e.g. `12 runs · 34,000 tokens · subscription`. */
  month: string;
  /** In all, in the same form. */
  all: string;
}

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-GB');
const fmtUsd = (n: number): string => `$${n.toFixed(n < 1 ? 3 : 2)}`;

function describePeriod(
  job: AutoJobUsageId,
  rows: readonly AutoJobUsageRow[],
  period: 'month' | 'all',
): string {
  const runs = (r: AutoJobUsageRow): number => (period === 'month' ? r.monthRuns : r.allRuns);
  const failed = (r: AutoJobUsageRow): number => (period === 'month' ? r.monthFailed : r.allFailed);
  const tokens = (r: AutoJobUsageRow): number => (period === 'month' ? r.monthTokens : r.allTokens);
  const usd = (r: AutoJobUsageRow): number | null => (period === 'month' ? r.monthUsd : r.allUsd);
  const sum = (rs: readonly AutoJobUsageRow[], f: (r: AutoJobUsageRow) => number): number =>
    rs.reduce((n, r) => n + f(r), 0);
  const total = sum(rows, runs);
  if (total === 0) return 'not run';
  const unit = job === 'paidSpeech' ? 'characters' : 'tokens';
  const parts = [`${fmtInt(total)} ${plural(total, 'run')}`];
  const fails = sum(rows, failed);
  if (fails > 0) parts.push(`${fmtInt(fails)} failed`);
  const tokenTotal = sum(rows, tokens);
  if (tokenTotal > 0) parts.push(`${fmtInt(tokenTotal)} ${unit}`);
  // A subscription's runs show tokens and no dollars; an API key's show dollars.
  const subscription = rows.filter((r) => r.billing === 'subscription');
  const api = rows.filter((r) => r.billing === 'api');
  if (api.length > 0) {
    const known = api.map(usd).filter((v): v is number => v !== null);
    parts.push(known.length > 0 ? fmtUsd(known.reduce((a, b) => a + b, 0)) : 'cost not reported');
  }
  if (subscription.length > 0) {
    parts.push(
      api.length > 0 ? `${fmtInt(sum(subscription, runs))} on subscription` : 'subscription',
    );
  }
  return parts.join(' · ');
}

/** One line per automatic AI job, from every host's usage rows, for Settings → Usage and the CLI. */
export function autoJobUsageLines(
  hosts: readonly (readonly AutoJobUsageRow[])[],
): AutoJobUsageLine[] {
  const rows = sumAutoJobUsage(hosts);
  return AUTO_JOB_USAGE_IDS.map((job) => {
    const own = rows.filter((r) => r.job === job);
    return {
      job,
      label: AUTO_JOB_LABEL[job],
      month: describePeriod(job, own, 'month'),
      all: describePeriod(job, own, 'all'),
    };
  });
}
