// A settings number field for a value with no preset choices: any number the
// setting can hold, from `min` up to `max` when it has one. Like
// PositiveNumberInput it keeps what is being typed in a draft and commits only
// a value that is valid.

import { useState, type JSX } from 'react';

export function NumberInput({
  value,
  onCommit,
  ariaLabel,
  testid,
  disabled,
  min,
  max,
  integer = false,
  step,
}: {
  value: number;
  onCommit: (next: number) => void;
  ariaLabel: string;
  testid: string;
  disabled?: boolean;
  /** The lowest value the setting holds; none when it has no floor. */
  min?: number;
  /** The highest value the setting holds; none when it has no ceiling. */
  max?: number;
  /** Refuse a fractional value. */
  integer?: boolean;
  step?: number;
}): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step ?? (integer ? 1 : 'any')}
      aria-label={ariaLabel}
      value={draft ?? String(value)}
      disabled={disabled}
      data-testid={testid}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const next = Number(raw);
        if (raw.trim() === '' || !Number.isFinite(next)) return;
        if (integer && !Number.isInteger(next)) return;
        if (min !== undefined && next < min) return;
        if (max !== undefined && next > max) return;
        onCommit(next);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
