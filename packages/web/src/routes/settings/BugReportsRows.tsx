import { formatAgo, problemText } from '@patch/client';
// Settings → Bug reports: the switch for automatic GitHub issues (off unless
// turned on) and the issues filed. Automatic reports carry only an error's
// message and stack, never a prompt or chat content. A person reporting a
// problem themselves goes to Settings → Report a problem (spec/21).

import type { JSX } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { OpenableLink } from '../../components/OpenableLink.js';
import { Toggle } from '../../components/Toggle.js';
import { useUiStore } from '../../stores/uiStore.js';
import { useQueryView } from '../../lib/useQueryView.js';
import { Disclosure, Group, LoadNote, Note, Row } from './ui.js';
import { errorCopy } from '@patch/wire';

type Issue = NonNullable<Awaited<ReturnType<typeof api.issueReporting>>['issues']>[number];

/** The newest filed issues in view; the rest fold away. */
const SHOWN_ISSUES = 10;

function issueRow(issue: Issue): JSX.Element {
  return (
    <Row
      key={issue.number}
      title={
        <a href={issue.url} target="_blank" rel="noreferrer" className="set-link">
          {issue.title ?? `#${issue.number}`}
        </a>
      }
      sub={[
        `#${issue.number}`,
        issue.count > 1 ? `seen ${issue.count} times` : null,
        formatAgo(issue.at ?? undefined),
      ]
        .filter((x): x is string => x !== null)
        .join(' · ')}
      testid={`issue-reporting-issue-${issue.number}`}
    />
  );
}

export function IssueReportingGroups(): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const read = useQuery({
    queryKey: ['issue-reporting'],
    queryFn: () => api.issueReporting(),
    refetchInterval: 15_000,
  });
  const { data: status, error } = read;
  const load = useQueryView(read, ['issue-reporting']);
  const issues = status?.issues ?? [];

  async function toggle(next: boolean): Promise<void> {
    try {
      qc.setQueryData(['issue-reporting'], await api.setIssueReporting(next));
    } catch (e) {
      pushError(errorCopy.title('loadListFailed'), { detail: problemText(e) });
    }
  }

  return (
    <>
      <LoadNote
        view={load.view}
        failed={error ? problemText(error) : ''}
        onRetry={load.retry}
        testid="issue-reporting-load"
      />
      <Group>
        <Row
          title="File errors automatically"
          sub="Server errors and app crashes become GitHub issues. Only the error, build and platform are sent, never chats or paths. A chat history fault also sends the chat's id."
          testid="issue-reporting"
        >
          <Toggle
            checked={status?.enabled ?? false}
            disabled={!status}
            onChange={(next) => void toggle(next)}
            testid="issue-reporting-toggle"
          />
        </Row>
        {status?.enabled && !status.tokenConfigured ? (
          <p className="set-error" role="alert" data-testid="issue-reporting-no-token">
            No GitHub token on the server (PATCH_ISSUE_GITHUB_TOKEN), so nothing can be filed.
          </p>
        ) : null}
        {status?.lastError && status.tokenConfigured ? (
          <p className="set-error" role="alert" data-testid="issue-reporting-error">
            {status.lastError}
          </p>
        ) : null}
        {status && status.pending > 0 ? (
          <Row
            title="Not filed yet"
            sub="Kept until GitHub accepts them"
            testid="issue-reporting-pending"
          >
            <span className="set-val" data-testid="issue-reporting-pending-value">
              {status.pending}
            </span>
          </Row>
        ) : null}
      </Group>
      {status ? (
        <Group label="Filed" testid="issue-reporting-filed">
          {issues.length === 0 ? (
            <Note testid="issue-reporting-none">Nothing filed yet</Note>
          ) : (
            issues.slice(0, SHOWN_ISSUES).map(issueRow)
          )}
          {issues.length > SHOWN_ISSUES ? (
            <Disclosure
              title="Older"
              summary={`${issues.length - SHOWN_ISSUES}`}
              testid="issue-reporting-older"
            >
              {issues.slice(SHOWN_ISSUES).map(issueRow)}
            </Disclosure>
          ) : null}
        </Group>
      ) : null}
      <Group>
        <div className="set-row">
          <OpenableLink
            className="btn"
            opens={{ kind: 'settings', page: 'report' }}
            data-testid="bug-open"
          >
            Report a problem
          </OpenableLink>
        </div>
      </Group>
    </>
  );
}
