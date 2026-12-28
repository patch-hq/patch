import type { JSX } from 'react';
import type { WebhookCheck, WebhookLast, WebhookLastRequest } from '@patch/wire/jobs';
import { adviceText, outcomeText, whenText } from './lastRequestCopy.js';

const BODY_SHOWN = 2000;

function Details({ req }: { req: WebhookLastRequest }): JSX.Element {
  const { signature } = req;
  const headers = Object.entries(req.headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  return (
    <details className="je-fold" data-testid="job-last-details">
      <summary>Details</summary>
      {signature ? (
        <dl className="je-facts">
          <dt>Signature received</dt>
          <dd data-testid="job-last-received-sig">{signature.received}</dd>
          <dt>Signature expected</dt>
          <dd data-testid="job-last-expected-sig">{signature.expected}</dd>
          <dt>Signed text</dt>
          <dd>
            <pre>{signature.signedText.slice(0, BODY_SHOWN)}</pre>
          </dd>
        </dl>
      ) : null}
      <dl className="je-facts">
        <dt>Headers</dt>
        <dd>
          <pre>{headers}</pre>
        </dd>
        <dt>Body</dt>
        <dd>
          <pre>{req.body.slice(0, BODY_SHOWN)}</pre>
        </dd>
      </dl>
    </details>
  );
}

/** What the webhook last received or turned away: one line, what to do, and the raw request behind Details. */
export function LastRequest({
  last,
  check,
  sender,
}: {
  last: WebhookLast | undefined;
  check: WebhookCheck;
  sender: string;
}): JSX.Element {
  const req = [last?.received, last?.rejected]
    .filter((r): r is WebhookLastRequest => r !== undefined)
    .sort((a, b) => b.at - a.at)[0];
  const advice = req ? adviceText(req, check, sender) : '';
  return (
    <details className="je-fold" data-testid="job-last">
      <summary>Last request</summary>
      {req ? (
        <>
          <p data-testid="job-last-line">
            {whenText(req.at)} ·{' '}
            <span className={req.rejected ? 'jf-problem-text' : undefined}>
              {outcomeText(req, check)}
            </span>
          </p>
          {advice ? <p className="je-muted">{advice}</p> : null}
          <Details req={req} />
        </>
      ) : (
        <p className="je-muted" data-testid="job-last-none">
          Nothing received yet.
        </p>
      )}
    </details>
  );
}
