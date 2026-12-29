// Privacy-preserving GitHub issue filer.
//
// Two ways in, one way out:
//   - automatic: every server error log line, uncaught exception and crash of
//     a person's app becomes a report — only when "Share bug reports" is on (off
//     by default);
//   - manual: the Report a bug button in a person's app, which always works
//     because pressing it is the consent, and says what it sent. An agent's report,
//     which a person was shown and allowed, is labelled as an agent's.
//
// What leaves is an ALLOWLIST: kind, build version, platform, a scrubbed error
// message, a scrubbed stack, and (manual only) the words the person typed and a
// route name. A refused history entry adds its chat id, its number and the two
// entries' types: without them the fault cannot be traced. Prompts, chat content,
// paths, hosts, other ids and log fields are not inputs here at all, so they
// cannot be sent by accident. Free text is then run through `scrub` (issue-scrub.ts).
//
// Reports go to a durable outbox first (synchronous write, so an uncaught
// exception that kills the process still files on the next start), then a
// flush files them. Repeats are collapsed by fingerprint, locally and by
// searching the repo, so one bug is one issue.
//
// NO FALLBACK: a report that cannot be filed stays in the outbox and the
// failure is the status shown in Settings; nothing is dropped quietly except
// past the outbox cap, which is logged.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import { normaliseMessage, scrubTo, topFrame } from './issue-scrub.js';

export type ReportKind = 'server-error' | 'uncaught' | 'client-crash' | 'manual';

/** A host entry the record refused because its seq was taken: where, and what the two entries are. */
export interface RefusedEntry {
  chatId: string;
  seq: number;
  sent: string;
  held: string;
}

export interface IssueReport {
  kind: ReportKind;
  /** The error message (automatic) or the person's title (manual). */
  message: string;
  stack?: string | undefined;
  /** Manual only: what the person typed. */
  description?: string | undefined;
  /** Surface that reported it, e.g. `web`, `mobile`, `server`. */
  surface?: string | undefined;
  /** Route pattern / screen name, never an id. */
  route?: string | undefined;
  build?: string | undefined;
  platform?: string | undefined;
  /** Manual only: the model in use, as the person confirmed in the preview. */
  model?: string | undefined;
  /** Manual only: an agent wrote it, and a person allowed it. */
  byAgent?: boolean | undefined;
  refusedEntry?: RefusedEntry | undefined;
}

interface StoredReport extends IssueReport {
  fingerprint: string;
  at: number;
}

interface FiledEntry {
  number: number;
  url: string;
  count: number;
  /** The issue's title and when it was filed; absent on entries from older builds. */
  title?: string;
  at?: number;
}

/** One filed issue, as Settings lists it. */
export interface FiledIssue {
  number: number;
  url: string;
  title: string | null;
  count: number;
  at: number | null;
}

const LISTED_ISSUES = 20;

interface State {
  filed: Record<string, FiledEntry>;
  outbox: StoredReport[];
  /** Epoch ms of each issue created in the last hour. */
  created: number[];
  lastError: string | null;
}

export interface IssueFilerStatus {
  enabled: boolean;
  repo: string;
  tokenConfigured: boolean;
  pending: number;
  filed: number;
  /** The most recently filed issues, newest first. */
  issues: FiledIssue[];
  lastError: string | null;
}

export interface IssueFilerOptions {
  dataDir: string;
  logger: Logger;
  repo: string;
  token: string | undefined;
  /** This server's own build, for reports that did not come with one. */
  version: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * The report for a turn failure a host sent (`chat.error` / `sdk_error`), or
 * null when it is not a bug in Patch. Host errors are logged on the host's own
 * logger, which the server's error hook never sees, so without this a failed
 * turn ("process ended mid-turn", a crashed session) was never filed. A usage
 * or rate limit is the account's state, not a defect, so it is left out. So is a
 process stopped by SIGTERM/SIGINT/SIGHUP: something outside Patch asked it to
 exit (a host restart or update, a service stop), which carries no defect.
 */
export function hostTurnFailureReport(event: WireEvent, from: string | null): IssueReport | null {
  if (event.type !== 'chat.error' || from === null) return null;
  const { code, message } = event.error;
  if (code !== 'sdk_error' || !message) return null;
  if (/usage limit|rate limit|out of credit/i.test(message)) return null;
  if (/terminated by signal SIG(TERM|INT|HUP)\b/.test(message)) return null;
  if (/Could not load AWS credentials|Token is expired|aws sso login/i.test(message)) return null;
  if (/API Error: No response from API/.test(message)) return null;
  // The machine cannot reach the API (firewall, proxy, no network): its setup, not Patch.
  if (/API Error: Connection refused/.test(message)) return null;
  // Claude Code's session ended by an abort (a stop, an interruption or a restart asked
  // for it): the turn is retried or stopped by design, so there is no defect to chase (#748).
  if (/\[session_crash\] error_name=AbortError\b/.test(message)) return null;
  // setSnoozed refuses on purpose (empty chat, no goal drafted, nothing running):
  // the chat is unchanged and the caller is told why, so it is not a defect.
  if (/^setSnoozed: /.test(message)) return null;
  // A turn sent in the seconds after a host starts, while it reads the login shell's PATH
  // (HostEnv.refusal): the turn is refused on purpose and a retry works, so it is not a defect.
  if (/^still reading your shell’s PATH/.test(message)) return null;
  // Auto mode's classifier could not check an action, so Claude Code refused to run it
  // (auto_mode_unchecked): the permission service was unavailable, and a retry or another
  // permission mode works. It is not a defect in Patch.
  if (/\[auto_mode_unchecked\]/.test(message)) return null;
  // Codex refused a model the signed-in ChatGPT account's plan does not include
  // (model_not_in_accessible_catalog): the account's entitlement, not a defect in Patch (#2786).
  if (
    /model_not_in_accessible_catalog|is not supported when using Codex with a ChatGPT account/.test(
      message,
    )
  )
    return null;
  // Claude Code refused because the signed-in Claude subscription has ended or a payment is past
  // due: the account's state, not a defect in Patch (#2793).
  if (/Claude Code can't use your Claude subscription/.test(message)) return null;
  return { kind: 'server-error', message, surface: 'host' };
}

export const AUTO_LABELS = ['auto-filed', 'bug'];
const MAX_OUTBOX = 50;
const MAX_NEW_PER_HOUR = 10;
const HOUR = 3_600_000;
const LIMITS = { message: 300, stack: 3_000, description: 4_000, field: 80 };

export class IssueFilerError extends Error {}

export class IssueFiler {
  private state: State;
  private enabled: boolean;
  private flushing: Promise<void> | null = null;
  private readonly settingsFile: string;
  private readonly stateFile: string;
  private readonly doFetch: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly opts: IssueFilerOptions) {
    this.settingsFile = join(opts.dataDir, 'issue-reporting.json');
    this.stateFile = join(opts.dataDir, 'issue-filer-state.json');
    this.doFetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.enabled = this.readEnabled();
    this.state = this.readState();
  }

  status(): IssueFilerStatus {
    return {
      enabled: this.enabled,
      repo: this.opts.repo,
      tokenConfigured: Boolean(this.opts.token),
      pending: this.state.outbox.length,
      filed: Object.keys(this.state.filed).length,
      issues: Object.values(this.state.filed)
        .map((e) => ({
          number: e.number,
          url: e.url,
          title: e.title ?? null,
          count: e.count,
          at: e.at ?? null,
        }))
        .sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.number - a.number)
        .slice(0, LISTED_ISSUES),
      lastError: this.state.lastError,
    };
  }

  setEnabled(enabled: boolean): void {
    this.writeAtomic(this.settingsFile, { enabled });
    this.enabled = enabled;
  }

  /**
   * Queue an automatic report. Synchronous and never throws: it is called from
   * the logger and from a dying process. Does nothing while reporting is off.
   */
  reportAuto(report: IssueReport): void {
    if (!this.enabled) return;
    try {
      this.enqueue(report);
    } catch (err) {
      this.opts.logger.warn({ err }, 'issue-filer: could not queue a report');
    }
  }

  /** File what is queued. Safe to call often; concurrent calls share one run. */
  flush(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /** File one report now, for the Report a bug button or an agent a person let; resolves to the issue URL. */
  async fileManual(report: IssueReport): Promise<string> {
    const stored = this.prepare({ ...report, kind: 'manual' });
    // A manual report is always its own issue: the person is describing something.
    stored.fingerprint = `manual-${this.now().toString(36)}-${stored.fingerprint.slice(0, 6)}`;
    const url = await this.create(stored, [
      'bug',
      report.byAgent ? 'agent-reported' : 'user-reported',
    ]);
    return url;
  }

  private prepare(report: IssueReport): StoredReport {
    const message = scrubTo(report.message, LIMITS.message);
    const stack = report.stack ? scrubTo(report.stack, LIMITS.stack) : undefined;
    const fingerprint = createHash('sha256')
      .update(
        [
          report.kind,
          normaliseMessage(report.message),
          topFrame(report.stack),
          // Each chat's numbering fault is its own issue.
          ...(report.refusedEntry ? [report.refusedEntry.chatId] : []),
        ].join('|'),
      )
      .digest('hex')
      .slice(0, 16);
    const field = (v: string | undefined): string | undefined =>
      v === undefined || v === '' ? undefined : scrubTo(v, LIMITS.field);
    return {
      kind: report.kind,
      message,
      ...(stack ? { stack } : {}),
      ...(report.description
        ? { description: scrubTo(report.description, LIMITS.description) }
        : {}),
      surface: field(report.surface),
      route: field(report.route),
      // A manual report is exactly what the person confirmed: a field they deleted stays gone.
      build: field(report.build) ?? (report.kind === 'manual' ? undefined : this.opts.version),
      platform:
        field(report.platform) ?? (report.kind === 'manual' ? undefined : `${process.platform}`),
      model: field(report.model),
      byAgent: report.byAgent,
      refusedEntry: report.refusedEntry,
      fingerprint,
      at: this.now(),
    };
  }

  private enqueue(report: IssueReport): void {
    const stored = this.prepare(report);
    const known = this.state.filed[stored.fingerprint];
    if (known) {
      known.count += 1;
      this.save();
      return;
    }
    if (this.state.outbox.some((r) => r.fingerprint === stored.fingerprint)) return;
    this.state.outbox.push(stored);
    if (this.state.outbox.length > MAX_OUTBOX) {
      const dropped = this.state.outbox.splice(0, this.state.outbox.length - MAX_OUTBOX);
      this.opts.logger.warn(
        { dropped: dropped.length },
        'issue-filer: outbox full, oldest reports dropped',
      );
    }
    this.save();
    void this.flush().catch(() => undefined);
  }

  private async drain(): Promise<void> {
    if (!this.opts.token) {
      this.fail('no GitHub token configured (PATCH_ISSUE_GITHUB_TOKEN)');
      return;
    }
    while (this.state.outbox.length > 0) {
      const next = this.state.outbox[0] as StoredReport;
      if (this.recentCreates() >= MAX_NEW_PER_HOUR) {
        this.fail(`rate limit: ${MAX_NEW_PER_HOUR} new issues an hour`);
        return;
      }
      try {
        await this.fileOne(next);
      } catch (err) {
        this.fail(err instanceof Error ? err.message : String(err));
        return;
      }
      this.state.outbox.shift();
      this.state.lastError = null;
      this.save();
    }
  }

  private async fileOne(report: StoredReport): Promise<void> {
    const existing = await this.search(report.fingerprint);
    if (existing) {
      this.state.filed[report.fingerprint] = {
        ...existing,
        count: 1,
        title: titleFor(report),
        at: this.now(),
      };
      return;
    }
    await this.create(report, AUTO_LABELS);
  }

  private recentCreates(): number {
    const cutoff = this.now() - HOUR;
    this.state.created = this.state.created.filter((t) => t > cutoff);
    return this.state.created.length;
  }

  private async gh(path: string, init: RequestInit = {}): Promise<unknown> {
    if (!this.opts.token) throw new IssueFilerError('no GitHub token configured');
    const res = await this.doFetch(`https://api.github.com${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.opts.token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'patch-issue-filer',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    if (!res.ok) {
      const text = (await res.text()).slice(0, 200);
      throw new IssueFilerError(`GitHub ${res.status} on ${init.method ?? 'GET'} ${path}: ${text}`);
    }
    return res.json();
  }

  private async search(fingerprint: string): Promise<{ number: number; url: string } | null> {
    const q = encodeURIComponent(
      `repo:${this.opts.repo} is:issue "${marker(fingerprint)}" in:body`,
    );
    const body = (await this.gh(`/search/issues?q=${q}&per_page=1`)) as {
      items?: { number: number; html_url: string }[];
    };
    const hit = body.items?.[0];
    return hit ? { number: hit.number, url: hit.html_url } : null;
  }

  private async create(report: StoredReport, labels: string[]): Promise<string> {
    const issue = (await this.gh(`/repos/${this.opts.repo}/issues`, {
      method: 'POST',
      body: JSON.stringify({ title: titleFor(report), body: bodyFor(report), labels }),
    })) as { number: number; html_url: string };
    this.state.created.push(this.now());
    this.state.filed[report.fingerprint] = {
      number: issue.number,
      url: issue.html_url,
      count: 1,
      title: titleFor(report),
      at: this.now(),
    };
    this.save();
    return issue.html_url;
  }

  private fail(message: string): void {
    this.state.lastError = message;
    this.save();
    // warn, not error: an error here would be filed as an issue about the filer.
    this.opts.logger.warn({ issueFiler: message }, 'issue-filer: not filed');
  }

  private readEnabled(): boolean {
    if (!existsSync(this.settingsFile)) return false;
    try {
      const parsed = JSON.parse(readFileSync(this.settingsFile, 'utf8')) as { enabled?: unknown };
      return parsed.enabled === true;
    } catch (err) {
      // A one-flag setting must not stop the server starting: log loudly, report disabled.
      this.opts.logger.warn({ err }, 'issue-filer: settings unreadable, issue reporting disabled');
      return false;
    }
  }

  private readState(): State {
    const empty: State = { filed: {}, outbox: [], created: [], lastError: null };
    if (!existsSync(this.stateFile)) return empty;
    try {
      return { ...empty, ...(JSON.parse(readFileSync(this.stateFile, 'utf8')) as Partial<State>) };
    } catch (err) {
      // Re-derivable (GitHub search finds earlier issues): log loudly and start clean.
      this.opts.logger.warn({ err }, 'issue-filer: state unreadable, starting empty');
      return empty;
    }
  }

  private save(): void {
    this.writeAtomic(this.stateFile, this.state);
  }

  private writeAtomic(file: string, value: unknown): void {
    mkdirSync(this.opts.dataDir, { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, file);
  }
}

function marker(fingerprint: string): string {
  return `patch-fp-${fingerprint}`;
}

const KIND_LABEL: Record<ReportKind, string> = {
  'server-error': 'Server error',
  uncaught: 'Server crash',
  'client-crash': 'App crash',
  manual: 'Bug report',
};

function titleFor(r: StoredReport): string {
  const first = (r.message.split('\n')[0] ?? '').slice(0, 100);
  return `[${KIND_LABEL[r.kind]}] ${first}`;
}

function bodyFor(r: StoredReport): string {
  const lines: string[] = [];
  if (r.description) lines.push(r.description, '');
  const rows: [string, string | undefined][] = [
    ['Build', r.build],
    ['Platform', r.platform],
    ['Surface', r.surface],
    ['Screen', r.route],
    ['Model', r.model],
    ['Chat', r.refusedEntry?.chatId],
    ['Entry', r.refusedEntry?.seq.toString()],
    ['Host sent', r.refusedEntry?.sent],
    ['Already held', r.refusedEntry?.held],
  ];
  const shown = rows.filter(([, v]) => v);
  if (shown.length > 0) {
    lines.push('| | |', '|---|---|', ...shown.map(([k, v]) => `| ${k} | ${v} |`));
  }
  lines.push('', '```', r.message, '```');
  if (r.stack)
    lines.push('', '<details><summary>Stack</summary>', '', '```', r.stack, '```', '</details>');
  lines.push(
    '',
    r.byAgent
      ? '_Written by an agent. A person was shown it and allowed it to be filed._'
      : r.kind === 'manual'
        ? '_Filed from the Report a bug button. Sent after the person reviewed and confirmed exactly this content._'
        : '_Filed automatically by Patch. Contains no prompts or chat content._',
    `<!-- ${marker(r.fingerprint)} -->`,
  );
  return lines.join('\n');
}
