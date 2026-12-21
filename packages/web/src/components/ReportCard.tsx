// A report (spec/14 § Reports): what an agent handed the user with `patch_report`.
// The same card in the Inbox (with the chat it came from, Open chat and Done) and
// in the chat's own transcript (with a Report chip and the time).

import type { JSX } from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { relativeTime } from '@patch/client';
import { Markdown } from './Markdown.js';
import { Tag } from './Tag.js';

export interface ReportCardProps {
  title: string;
  body: string;
  createdAt: number | undefined;
  /** In the Inbox: the chat it came from. Absent in the transcript, which is that chat. */
  chatName?: string;
  done?: boolean;
  onOpenChat?(): void;
  onDone?(): void;
  testId?: string;
}

export function ReportCard({
  title,
  body,
  createdAt,
  chatName,
  done = false,
  onOpenChat,
  onDone,
  testId = 'report-card',
}: ReportCardProps): JSX.Element {
  const inTranscript = chatName === undefined;
  return (
    <article
      className={`report-card${inTranscript ? ' in-transcript' : ''}${done ? ' is-done' : ''}`}
      data-testid={testId}
    >
      <header className="report-card-head">
        {inTranscript ? (
          <>
            <Tag tone="accent">Report</Tag>
            <span className="report-from" />
          </>
        ) : (
          <span className="report-from" data-testid="report-from">
            {chatName}
          </span>
        )}
        {createdAt !== undefined ? <span>{relativeTime(createdAt)}</span> : null}
        {onOpenChat ? (
          <button
            type="button"
            className="icon-btn triage-icon-btn"
            data-testid="report-open"
            aria-label="Open chat"
            title="Open chat"
            onClick={onOpenChat}
          >
            <ArrowUpRight size={16} aria-hidden="true" />
          </button>
        ) : null}
      </header>
      <h2 className="report-title" data-testid="report-title">
        {title}
      </h2>
      <div className="content md" data-testid="report-body">
        <Markdown content={body} />
      </div>
      {onDone && !done ? (
        <button
          type="button"
          className="btn btn-lg report-done-btn"
          data-testid="report-done"
          onClick={onDone}
        >
          <Check size={14} aria-hidden /> Done
        </button>
      ) : null}
    </article>
  );
}
