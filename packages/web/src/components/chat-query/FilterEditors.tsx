// The three ways a filter's value is edited (spec/14 § Lifecycle views):
// pick from options, a date range, a count range.
import { useState, type JSX } from 'react';
import { DATE_QUICK_PICKS, type CountRange, type TimeRange } from '@patch/wire';

export interface Option {
  id: string;
  label: string;
}

/** Pick one or several of `options`; picking none clears the filter. */
export function ChoiceEditor({
  options,
  selected,
  multi,
  onChange,
}: {
  options: readonly Option[];
  selected: readonly string[];
  multi: boolean;
  onChange: (ids: string[]) => void;
}): JSX.Element {
  const toggle = (id: string): void => {
    if (!multi) return onChange(selected.includes(id) ? [] : [id]);
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  };
  return (
    <div className="cq-options" role={multi ? 'group' : 'radiogroup'}>
      {options.map((o) => (
        <label key={o.id} className="cq-option">
          <input
            type={multi ? 'checkbox' : 'radio'}
            checked={selected.includes(o.id)}
            onChange={() => toggle(o.id)}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

const DAY_MS = 86_400_000;
const dayInput = (ms: number | undefined): string =>
  ms === undefined
    ? ''
    : new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
/** Midnight local time of a `yyyy-mm-dd` value; `end` is the last millisecond of that day. */
const fromDayInput = (v: string, end: boolean): number | undefined => {
  if (v === '') return undefined;
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  const start = new Date(y, m - 1, d).getTime();
  return end ? start + DAY_MS - 1 : start;
};

export function DateRangeEditor({
  value,
  now,
  onChange,
}: {
  value: TimeRange | undefined;
  now: number;
  onChange: (range: TimeRange | undefined) => void;
}): JSX.Element {
  const [custom, setCustom] = useState(value ?? {});
  const set = (next: TimeRange): void => {
    setCustom(next);
    const clean: TimeRange = {
      ...(next.from !== undefined ? { from: next.from } : {}),
      ...(next.to !== undefined ? { to: next.to } : {}),
    };
    if (clean.from !== undefined && clean.to !== undefined && clean.from > clean.to) return;
    onChange(Object.keys(clean).length === 0 ? undefined : clean);
  };
  return (
    <div className="cq-range">
      <div className="cq-picks">
        {DATE_QUICK_PICKS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="cq-pick"
            data-testid={`cq-pick-${p.id}`}
            onClick={() => set(p.range(now))}
          >
            {p.label}
          </button>
        ))}
      </div>
      <label className="cq-field">
        From
        <input
          type="date"
          data-testid="cq-range-from"
          value={dayInput(custom.from)}
          onChange={(e) => set({ ...custom, from: fromDayInput(e.target.value, false) })}
        />
      </label>
      <label className="cq-field">
        To
        <input
          type="date"
          data-testid="cq-range-to"
          value={dayInput(custom.to)}
          onChange={(e) => set({ ...custom, to: fromDayInput(e.target.value, true) })}
        />
      </label>
    </div>
  );
}

export function CountEditor({
  value,
  onChange,
}: {
  value: CountRange | undefined;
  onChange: (range: CountRange | undefined) => void;
}): JSX.Element {
  const set = (key: 'min' | 'max', raw: string): void => {
    const next: CountRange = { ...value };
    if (raw === '') delete next[key];
    else next[key] = Math.max(0, Math.floor(Number(raw)));
    if (next.min !== undefined && next.max !== undefined && next.min > next.max) return;
    onChange(Object.keys(next).length === 0 ? undefined : next);
  };
  return (
    <div className="cq-range">
      <label className="cq-field">
        At least
        <input
          type="number"
          min={0}
          data-testid="cq-count-min"
          value={value?.min ?? ''}
          onChange={(e) => set('min', e.target.value)}
        />
      </label>
      <label className="cq-field">
        At most
        <input
          type="number"
          min={0}
          data-testid="cq-count-max"
          value={value?.max ?? ''}
          onChange={(e) => set('max', e.target.value)}
        />
      </label>
    </div>
  );
}
