// Report a problem (spec/21 § Report a problem): what the server returns to
// the report screen, and the issue text, link and zip every surface builds
// from it the same way. The reporter files the issue themselves on GitHub;
// nothing here sends anything.

import { strToU8, zipSync } from 'fflate';
import { z } from 'zod';

/** "Logs from the last …", in hours. */
export const REPORT_WINDOW_HOURS = [1, 2, 6, 24] as const;
export const REPORT_DEFAULT_WINDOW_HOURS = 2;
/** Each log keeps at most its newest this many bytes. */
export const REPORT_LOG_MAX_BYTES = 4 * 1024 * 1024;
/** GitHub refuses new-issue links much past 8 KB; a longer body goes by clipboard. */
export const ISSUE_URL_MAX = 7500;

/** One row of the versions table. `label` is a kind ("Android phone 2"), never a device's own name. */
export const ReportVersionRow = z.object({
  label: z.string(),
  version: z.string().nullable(),
  nativeVersion: z.string().nullable(),
});
export type ReportVersionRow = z.infer<typeof ReportVersionRow>;

/** A log the report can include. `name` is the device's own name, shown only on the reporter's screen. */
export const ReportSource = z.object({
  id: z.string(),
  kind: z.enum(['device', 'host']),
  label: z.string(),
  name: z.string(),
  file: z.string(),
  current: z.boolean(),
  /** Why it cannot be collected now; absent when it can. */
  unavailable: z.string().optional(),
});
export type ReportSource = z.infer<typeof ReportSource>;

/** `GET /api/problem-report`. */
export const ProblemReportInfo = z.object({
  repo: z.string(),
  /** What the reporting surface is called in the report: "Desktop", "Android phone 2". */
  reporter: z.string(),
  developerLogging: z.boolean(),
  versions: z.array(ReportVersionRow),
  sources: z.array(ReportSource),
});
export type ProblemReportInfo = z.infer<typeof ProblemReportInfo>;

/** `POST /api/problem-report/log` body. `salt` keeps one report's id pseudonyms consistent across its logs. */
export const ProblemReportLogRequest = z
  .object({
    source: z.string().min(1),
    hours: z
      .number()
      .int()
      .refine(
        (h) => (REPORT_WINDOW_HOURS as readonly number[]).includes(h),
        'hours is 1, 2, 6 or 24',
      ),
    salt: z.string().min(8).max(64),
  })
  .strict();
export type ProblemReportLogRequest = z.infer<typeof ProblemReportLogRequest>;

/** One scrubbed log, exactly as it will go in the zip. */
export const ProblemReportLog = z.object({
  source: z.string(),
  file: z.string(),
  content: z.string(),
  lines: z.number().int(),
  bytes: z.number().int(),
  /** Epoch ms of the first and last timed line; null when no line carried a time. */
  from: z.number().nullable(),
  to: z.number().nullable(),
  /** The window held more than REPORT_LOG_MAX_BYTES and the oldest lines were dropped. */
  trimmed: z.boolean(),
});
export type ProblemReportLog = z.infer<typeof ProblemReportLog>;

/** What the reporting device says about itself, which the server cannot know. */
export interface ReportingDevice {
  label: string;
  os: string | null;
}

/** How the reporter's own screen names a source: its kind and the device's own name, which never leaves the account. */
export function sourceTitle(s: ReportSource): string {
  const kind = s.label.split(' · ')[0] ?? s.label;
  return `${kind} · ${s.name}`;
}

export function zipName(now: Date): string {
  return `patch-report-${now.toISOString().slice(0, 10)}.zip`;
}

export function versionsMarkdown(rows: ReportVersionRow[], reporter: ReportingDevice): string {
  const lines = ['| Device | Patch |', '| --- | --- |'];
  for (const r of rows) {
    const v = r.version ?? 'not connected';
    lines.push(`| ${r.label} | ${r.nativeVersion ? `${v} (app ${r.nativeVersion})` : v} |`);
  }
  const from = reporter.os ? `${reporter.label}, ${reporter.os}` : reporter.label;
  return `${lines.join('\n')}\n\nReported from: ${from}`;
}

export function issueBody(opts: {
  description: string;
  versions: string | null;
  logs: { files: string[]; zip: string; hours: number } | null;
}): string {
  const parts = [opts.description.trim()];
  if (opts.versions !== null) parts.push(`### Versions\n\n${opts.versions}`);
  if (opts.logs !== null && opts.logs.files.length > 0) {
    const window = opts.logs.hours === 1 ? 'hour' : `${opts.logs.hours} hours`;
    parts.push(
      `### Logs\n\n${opts.logs.zip}, the last ${window}, scrubbed: ${opts.logs.files.join(', ')}\n\n` +
        `<!-- Drag ${opts.logs.zip} into this box before submitting. -->`,
    );
  }
  return parts.join('\n\n');
}

/**
 * The new-issue link. A body too long for a link is left out (`inLink: false`):
 * the surface puts it on the clipboard and the link's body asks for a paste.
 */
export function newIssueUrl(
  repo: string,
  title: string,
  body: string,
): { url: string; inLink: boolean } {
  const base = `https://github.com/${repo}/issues/new`;
  const full = `${base}?${new URLSearchParams({ title, body }).toString()}`;
  if (full.length <= ISSUE_URL_MAX) return { url: full, inLink: true };
  const paste = 'The report is on your clipboard: paste it here.';
  return {
    url: `${base}?${new URLSearchParams({ title, body: paste }).toString()}`,
    inLink: false,
  };
}

/** The chosen logs as one zip, a file per log. */
export function reportZip(logs: { file: string; content: string }[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const l of logs) files[l.file] = strToU8(l.content);
  return zipSync(files, { level: 6 });
}
