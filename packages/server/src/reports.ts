// Reports — what agents hand the user with `patch_report` (spec/01 § Reports,
// spec/09 § `patch_report`). One file per report in `<data>/reports/`, written
// atomically, loaded at start. A report is open until the user is done with it,
// then done for good.
//
// A file that cannot be read is never read as no report and never deleted: it
// is logged and carried on `reports.state` as `loadError`, while the rest load.
// One bad file must not take the server, and every chat with it, down.

import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { ReportView, type ReportsStateEvent } from '@patch/wire';

export const REPORT_TITLE_MAX = 120;
export const REPORT_BODY_MAX = 8000;
/** The open list `reports.state` carries, newest first. */
export const OPEN_SENT_MAX = 200;
export const DONE_PAGE_MAX = 100;
export const DONE_PAGE_DEFAULT = 30;

export class ReportError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ReportStoreOptions {
  dir: string;
  nowMs: () => number;
  idGenerator: () => string;
  logger: Logger;
}

const FILE_RE = /^[A-Za-z0-9_-]{1,64}\.json$/;

export class ReportStore {
  private readonly reports = new Map<string, ReportView>();
  private readonly handlers = new Set<() => void>();
  private readonly loadErrors: string[] = [];

  constructor(private readonly opts: ReportStoreOptions) {
    mkdirSync(opts.dir, { recursive: true });
    for (const name of readdirSync(opts.dir)) {
      if (!FILE_RE.test(name)) continue;
      const path = join(opts.dir, name);
      try {
        const report = ReportView.parse(JSON.parse(readFileSync(path, 'utf8')));
        this.reports.set(report.id, report);
      } catch (err) {
        opts.logger.error({ err: (err as Error).message, path }, 'reports: unreadable file');
        this.loadErrors.push(`${name}: ${(err as Error).message.split('\n')[0]}`);
      }
    }
  }

  /** Keep a report the agent wrote. */
  add(input: { chatId: string; title: string; body: string }): ReportView {
    const title = input.title.trim();
    const body = input.body.trim();
    if (!input.chatId) throw new ReportError(400, 'chatId is required');
    if (!title) throw new ReportError(400, 'title is required');
    if (title.length > REPORT_TITLE_MAX) {
      throw new ReportError(400, `title is over ${REPORT_TITLE_MAX} characters`);
    }
    if (title.includes('\n')) throw new ReportError(400, 'title must be one line');
    if (!body) throw new ReportError(400, 'body is required');
    if (body.length > REPORT_BODY_MAX) {
      throw new ReportError(400, `body is over ${REPORT_BODY_MAX} characters`);
    }
    const report: ReportView = {
      id: this.opts.idGenerator(),
      chatId: input.chatId,
      title,
      body,
      createdAt: this.opts.nowMs(),
    };
    if (!FILE_RE.test(`${report.id}.json`)) throw new Error(`reports: bad id ${report.id}`);
    this.write(report);
    this.reports.set(report.id, report);
    this.emit();
    return report;
  }

  get(id: string): ReportView | undefined {
    return this.reports.get(id);
  }

  /** Marks one report done. Done on a done report changes nothing. */
  done(id: string): ReportView {
    const report = this.reports.get(id);
    if (!report) throw new ReportError(404, `no report ${id}`);
    if (report.doneAt !== undefined) return report;
    const next = { ...report, doneAt: this.opts.nowMs() };
    this.write(next);
    this.reports.set(id, next);
    this.emit();
    return next;
  }

  /** Marks every open report of a chat done; returns the ids it marked. */
  doneForChat(chatId: string): string[] {
    const at = this.opts.nowMs();
    const marked: string[] = [];
    for (const report of this.reports.values()) {
      if (report.chatId !== chatId || report.doneAt !== undefined) continue;
      const next = { ...report, doneAt: at };
      this.write(next);
      this.reports.set(report.id, next);
      marked.push(report.id);
    }
    if (marked.length > 0) this.emit();
    return marked;
  }

  /** Whether the chat still has an open report. */
  hasOpen(chatId: string): boolean {
    for (const r of this.reports.values()) {
      if (r.chatId === chatId && r.doneAt === undefined) return true;
    }
    return false;
  }

  /** The open reports, newest first. */
  open(): ReportView[] {
    return [...this.reports.values()]
      .filter((r) => r.doneAt === undefined)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  }

  /** Done reports, newest done first, a page at a time: those done before `before` (ms). */
  donePage(before: number | undefined, limit: number): { reports: ReportView[]; more: boolean } {
    const all = [...this.reports.values()]
      .filter((r) => r.doneAt !== undefined && (before === undefined || r.doneAt < before))
      .sort((a, b) => b.doneAt! - a.doneAt! || b.id.localeCompare(a.id));
    return { reports: all.slice(0, limit), more: all.length > limit };
  }

  state(): ReportsStateEvent {
    return {
      type: 'reports.state',
      open: this.open().slice(0, OPEN_SENT_MAX),
      ...(this.loadErrors.length > 0
        ? { loadError: `Could not read ${this.loadErrors.join('; ')}` }
        : {}),
    };
  }

  onChange(handler: () => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  private write(report: ReportView): void {
    const path = join(this.opts.dir, `${report.id}.json`);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(report));
    renameSync(tmp, path);
  }

  private emit(): void {
    for (const h of this.handlers) {
      try {
        h();
      } catch (err) {
        this.opts.logger.warn({ err: (err as Error).message }, 'reports: change handler threw');
      }
    }
  }
}
