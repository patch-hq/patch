import type { JSX } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { OpenableLink } from '../../../components/OpenableLink.js';
import type { FollowCondition } from '@patch/client';
import { type SequenceStep } from '../model/sequences.js';
import { Select } from '../../../components/Select.js';

interface Props {
  step: SequenceStep;
  indent: number;
  canUp: boolean;
  canDown: boolean;
  onCondition(on: FollowCondition): void;
  onMove(direction: -1 | 1): void;
  onRemove(): void;
}

const CONDITIONS: ReadonlyArray<{ value: FollowCondition; label: string }> = [
  { value: 'success', label: 'On success' },
  { value: 'any', label: 'Always' },
];

/** The condition above the step says when it runs after the one before it. */
export function StepRow({
  step,
  indent,
  canUp,
  canDown,
  onCondition,
  onMove,
  onRemove,
}: Props): JSX.Element {
  const { job } = step;
  return (
    <li className="seq-item" style={{ ['--indent' as string]: indent }}>
      <Select
        className="seq-cond"
        aria-label={`When ${job.name} runs`}
        data-testid={`step-cond-${job.id}`}
        value={step.on}
        onChange={(e) => onCondition(e.target.value as FollowCondition)}
      >
        {CONDITIONS.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </Select>
      <div className="seq-step" data-testid={`step-${job.id}`}>
        <span className="seq-n">{step.number + 1}</span>
        <OpenableLink opens={{ kind: 'jobRuns', jobId: job.id }} className="seq-name">
          {job.name}
        </OpenableLink>
        <button
          type="button"
          className="seq-btn"
          aria-label={`Move ${job.name} up`}
          data-testid={`step-up-${job.id}`}
          disabled={!canUp}
          onClick={() => onMove(-1)}
        >
          <ChevronUp size={20} aria-hidden />
        </button>
        <button
          type="button"
          className="seq-btn"
          aria-label={`Move ${job.name} down`}
          data-testid={`step-down-${job.id}`}
          disabled={!canDown}
          onClick={() => onMove(1)}
        >
          <ChevronDown size={20} aria-hidden />
        </button>
        <button
          type="button"
          className="seq-btn"
          aria-label={`Remove ${job.name}`}
          data-testid={`step-remove-${job.id}`}
          onClick={onRemove}
        >
          <X size={20} aria-hidden />
        </button>
      </div>
    </li>
  );
}
