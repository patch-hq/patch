// An answer to a decision card, drawn as its record in the transcript (spec/14 § Decision cards).
import type { JSX } from 'react';
import type { DecisionRecord } from '@patch/wire';

export function DecisionRecordCard({ record }: { record: DecisionRecord }): JSX.Element {
  return (
    <div className="dc-record" data-testid="decision-record" data-kind={record.kind}>
      <div className="r-head">
        <span className="r-kind">{record.kind === 'answer' ? 'Answer' : 'Decision'}</span>
        <span className="r-title">{record.title}</span>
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
  );
}
