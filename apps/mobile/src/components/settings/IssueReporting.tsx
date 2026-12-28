// Whether server errors and app crashes are filed as GitHub issues (`api.setIssueReporting`), and
// what has been filed: the same facts web's Bug reports page shows.

import type { IssueReportingStatus } from '@patch/client';
import React from 'react';
import { Linking } from 'react-native';
import { api } from '../../api/rest';
import { agoLabel } from './hostSend';
import { Row } from '../ui/Row';
import { problemText } from '@patch/client';
import { ErrorLine, RowValue, ToggleSwitch } from './ui';

const SHOWN_ISSUES = 10;
const REFRESH_MS = 15_000;

export function IssueReporting(): React.ReactElement {
  const [status, setStatus] = React.useState<IssueReportingStatus | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    const read = (): void => {
      api.issueReporting().then(
        (s) => live && setStatus(s),
        (e: unknown) => live && setError(problemText(e)),
      );
    };
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const toggle = (next: boolean): void => {
    setError(null);
    api.setIssueReporting(next).then(setStatus, (e: unknown) => setError(problemText(e)));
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
            disabled={status === null}
            onChange={toggle}
          />
        }
      >
        {error ? <ErrorLine testID="issue-reporting-fetch-error" message={error} /> : null}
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
