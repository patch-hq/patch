import type { Dispatch, JSX } from 'react';
import {
  GOAL_STRICTNESS_LABELS,
  type GoalEditorAction,
  type GoalEditorState,
  type GoalStrictness,
  type ReminderEvery,
} from '@patch/wire';

const STRICTNESS = Object.keys(GOAL_STRICTNESS_LABELS) as GoalStrictness[];
const DEFAULT_N = 5;

function Cadence({
  label,
  off,
  testId,
  value,
  onChange,
}: {
  label: string;
  off: string;
  testId: string;
  value: ReminderEvery | null;
  onChange: (next: ReminderEvery | null) => void;
}): JSX.Element {
  return (
    <div className="ge-opt">
      <span className="l">{label}</span>
      <div className="ge-cadence">
        <select
          data-testid={`${testId}-unit`}
          aria-label={label}
          value={value?.unit ?? 'off'}
          onChange={(e) => {
            const unit = e.target.value;
            onChange(
              unit === 'off'
                ? null
                : { unit: unit as ReminderEvery['unit'], n: value?.n ?? DEFAULT_N },
            );
          }}
        >
          <option value="off">{off}</option>
          <option value="turns">Every N turns</option>
          <option value="minutes">Every N minutes</option>
        </select>
        {value !== null && (
          <input
            type="number"
            min={1}
            max={10000}
            data-testid={`${testId}-n`}
            aria-label={`${label} every`}
            value={value.n}
            onChange={(e) => onChange({ unit: value.unit, n: Number(e.target.value) })}
          />
        )}
      </div>
    </div>
  );
}

/** The options of the whole set: how it is judged, and the two cadences. */
export function GoalOptions({
  state,
  dispatch,
}: {
  state: GoalEditorState;
  dispatch: Dispatch<GoalEditorAction>;
}): JSX.Element {
  return (
    <div className="ge-opts">
      <div className="ge-opt">
        <span className="l">Judge</span>
        <div>
          <select
            data-testid="goal-strictness"
            aria-label="Judge"
            value={state.strictness}
            onChange={(e) =>
              dispatch({ type: 'setStrictness', strictness: e.target.value as GoalStrictness })
            }
          >
            {STRICTNESS.map((s) => (
              <option key={s} value={s}>
                {GOAL_STRICTNESS_LABELS[s].label}
              </option>
            ))}
          </select>
          <div className="hint" data-testid="goal-strictness-detail">
            {GOAL_STRICTNESS_LABELS[state.strictness].detail}
          </div>
        </div>
      </div>
      <Cadence
        label="Check in"
        off="Off"
        testId="goal-checkin"
        value={state.checkInEvery}
        onChange={(every) => dispatch({ type: 'setCheckIn', every })}
      />
      <Cadence
        label="Remind agent"
        off="Never"
        testId="goal-remind"
        value={state.remindEvery}
        onChange={(every) => dispatch({ type: 'setRemind', every })}
      />
    </div>
  );
}
