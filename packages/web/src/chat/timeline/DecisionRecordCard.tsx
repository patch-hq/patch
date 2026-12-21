// An answer to a decision card, drawn as its record in the transcript (spec/14 § Decision cards):
// the short answer, then exactly what the agent received, folded like the other system lines.
import type { JSX } from 'react';
import type { DecisionRecord } from '@patch/wire';
import { ToolDisclosure } from '../../components/ToolDisclosure.js';
import { SystemContextText } from './messageParts.js';

const KIND_LABEL: Record<DecisionRecord['kind'], string> = {
  answer: 'Answer',
  decision: 'Decision',
  ticked: 'Ticked',
};

export function DecisionRecordCard({
  record,
  sent,
  queued = false,
}: {
  record: DecisionRecord;
  /** The turn's own text: what the agent received. */
  sent: string;
  queued?: boolean;
}): JSX.Element {
  return (
    <div className="dc-record-wrap" data-testid="decision-record-wrap">
      <div
        className={`dc-record${queued ? ' queued' : ''}`}
        data-testid="decision-record"
        data-kind={record.kind}
        data-queued={queued ? 'true' : undefined}
      >
        <div className="r-head">
          <span className="r-kind">{KIND_LABEL[record.kind]}</span>
          <span className="r-title">{record.title}</span>
          {queued ? (
            <span className="r-queued" data-testid="decision-record-queued">
              Queued
            </span>
          ) : null}
        </div>
        {record.answer !== null ? <div className="r-answer">{record.answer}</div> : null}
        {record.draft !== null ? (
          <div className="r-note" data-testid="decision-record-draft">
            {record.draft}
          </div>
        ) : null}
        {record.note !== null ? (
          <div className="r-note" data-testid="decision-record-note">
            {record.note}
          </div>
        ) : null}
      </div>
      <div className="system-context-group">
        <ToolDisclosure
          testid="decision-record-sent"
          variant="system-context"
          summary="What the agent received"
          detail={<SystemContextText text={sent} />}
        />
      </div>
    </div>
  );
}
