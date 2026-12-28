import { useState, type JSX } from 'react';
import { X } from 'lucide-react';
import { CONDITION_OPS, compileConditions, parseConditions, type Condition } from './conditions.js';
import { Field } from './Field.js';
import { Select } from '../../../components/Select.js';

const BLANK: Condition = { field: '', op: 'is', value: '' };

/**
 * "Only when": one condition per row. The filter stays one expression; a saved
 * one the rows cannot say is shown as that expression, which is what it is.
 */
export function ConditionRows({
  filter,
  onChange,
  error,
}: {
  filter: string;
  onChange(next: string): void;
  error?: string | undefined;
}): JSX.Element {
  // Rows still being typed (no field yet) cannot be in the filter, so they are kept here.
  const [local, setLocal] = useState<Condition[] | null>(null);
  const complete = (list: Condition[]): Condition[] => list.filter((r) => r.field !== '');
  const rows =
    local !== null && compileConditions(complete(local)) === filter
      ? local
      : parseConditions(filter);
  if (rows === null) {
    return (
      <Field label="Only when" error={error}>
        <input value={filter} data-testid="job-filter" onChange={(e) => onChange(e.target.value)} />
      </Field>
    );
  }
  const set = (next: Condition[]): void => {
    setLocal(next);
    onChange(compileConditions(complete(next)));
  };
  const edit = (i: number, change: Partial<Condition>): void =>
    set(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  return (
    <Field label="Only when" group error={error}>
      <div className="je-conds" data-testid="job-conditions">
        {rows.map((r, i) => (
          <div key={i} className="je-cond" data-testid="job-condition">
            <input
              value={r.field}
              placeholder="field"
              aria-label="Field"
              data-testid="job-condition-field"
              onChange={(e) => edit(i, { field: e.target.value })}
            />
            <Select
              value={r.op}
              aria-label="Operator"
              data-testid="job-condition-op"
              onChange={(e) => edit(i, { op: e.target.value as Condition['op'] })}
            >
              {CONDITION_OPS.map(([op, text]) => (
                <option key={op} value={op}>
                  {text}
                </option>
              ))}
            </Select>
            {r.op === 'exists' ? (
              <span />
            ) : (
              <input
                value={r.value}
                placeholder="value"
                aria-label="Value"
                data-testid="job-condition-value"
                onChange={(e) => edit(i, { value: e.target.value })}
              />
            )}
            <button
              type="button"
              className="btn-icon"
              aria-label="Remove condition"
              data-testid="job-condition-remove"
              onClick={() => set(rows.filter((_, j) => j !== i))}
            >
              <X size={16} aria-hidden />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="link-btn"
          data-testid="job-condition-add"
          onClick={() => set([...rows, BLANK])}
        >
          Add condition
        </button>
      </div>
    </Field>
  );
}
