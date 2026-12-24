// A report (spec/14 § Reports) in its chat's own transcript: what an agent handed
// the user with `patch_report`. The Inbox shows it on the chat's card.

import type { JSX } from 'react';
import { relativeTime } from '@patch/client';
import { Markdown } from './Markdown.js';
import { Tag } from './Tag.js';

export function ReportCard({
  title,
  body,
  createdAt,
}: {
  title: string;
  body: string;
  createdAt: number | undefined;
}): JSX.Element {
  return (
    <article className="report-card" data-testid="report-card">
      <header className="report-card-head">
        <Tag tone="accent">Report</Tag>
        {createdAt !== undefined ? <span>{relativeTime(createdAt)}</span> : null}
      </header>
      <h2 className="report-title" data-testid="report-title">
        {title}
      </h2>
      <div className="content md" data-testid="report-body">
        <Markdown content={body} />
      </div>
    </article>
  );
}
