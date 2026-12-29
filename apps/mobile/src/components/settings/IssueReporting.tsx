// Whether server errors and app crashes are filed as GitHub issues (`api.setIssueReporting`), and
// what has been filed: the same facts web's Bug reports page shows.

import type { IssueReportingStatus } from '@patch/client';
import React from 'react';
import { Linking } from 'react-native';
import { api } from '../../api/rest';
import { agoLabel } from './hostSend';
import { Row } from '../ui/Row';
import { problemText, reworded, useScreenLoad } from '@patch/client';
import { ErrorLine, LoadLine, RowValue, ToggleSwitch } from './ui';

const SHOWN_ISSUES = 10;
const REFRESH_MS = 15_000;

export function IssueReporting(): React.ReactElement {
  const read = useScreenLoad<IssueReportingStatus>('issue-reporting', () =>
    api.issueReporting().catch((e: unknown) => {
      throw reworded(e, problemText(e));
    }),
  );
  const { value, refresh, retry } = read;
  // What a write answered, until the next read.
  const [written, setWritten] = React.useState<IssueReportingStatus | null>(null);
  React.useEffect(() => setWritten(null), [value]);
  const status = written ?? value;
  const [error, setError] = React.useState<string | null>(null);
  // A tick joins an ask still out, so a page left open with no connection holds one request, not one a tick.
  React.useEffect(() => {
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  const toggle = (next: boolean): void => {
    setError(null);
    api.setIssueReporting(next).then(setWritten, (e: unknown) => setError(problemText(e)));
  };
  return (
    <>
      <Row
        title="File errors automatically"
        subtitle="Server errors and app crashes become GitHub issues. Only the error, build and platform are sent, never chats or paths. A chat history fault also sends the chat's id."
        right={
          <ToggleSwitch
            testID="issue-reporting"
            label="File errors automatically"
            value={status?.enabled ?? false}
            disabled={status === undefined}
            onChange={toggle}
          />
        }
      >
        <LoadLine
          view={read.view}
          failed={read.error ?? ''}
          onRetry={() => void retry()}
          testID={read.view === 'failed' ? 'issue-reporting-fetch-error' : 'issue-reporting-load'}
        />
        {error ? <ErrorLine testID="issue-reporting-write-error" message={error} /> : null}
        {status?.enabled && !status.tokenConfigured ? (
          <ErrorLine
            testID="issue-reporting-no-token"
            message="No GitHub token on the server (PATCH_ISSUE_GITHUB_TOKEN), so nothing can be filed."
          />
        ) : null}
        {status?.lastError && status.tokenConfigured ? (
          <ErrorLine testID="issue-reporting-error" message={status.lastError} />
        ) : null}
      </Row>
      {status && status.pending > 0 ? (
        <Row
          title="Not filed yet"
          subtitle="Kept until GitHub accepts them"
          right={
            <RowValue testID="issue-reporting-pending-value">{String(status.pending)}</RowValue>
          }
        />
      ) : null}
      {status?.issues?.slice(0, SHOWN_ISSUES).map((issue) => (
        <Row
          key={issue.number}
          testID={`issue-reporting-issue-${issue.number}`}
          title={issue.title ?? `#${issue.number}`}
          subtitle={[
            `#${issue.number}`,
            issue.count > 1 ? `seen ${issue.count} times` : null,
            issue.at ? agoLabel(issue.at) : null,
          ]
            .filter((x): x is string => x !== null)
            .join(' · ')}
          onPress={() => void Linking.openURL(issue.url)}
        />
      ))}
    </>
  );
}
