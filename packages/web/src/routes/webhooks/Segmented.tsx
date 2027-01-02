import type { JSX } from 'react';

/** One choice among a few, drawn as the segmented control of the Webhooks pages. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  testId,
  disabled = false,
}: {
  options: readonly T[];
  value: T;
  onChange(next: T): void;
  label: string;
  testId?: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <div className="wh-seg" role="tablist" aria-label={label} data-testid={testId}>
      {options.map((o) => (
        <button
          key={o}
          type="button"
          role="tab"
          aria-selected={o === value}
          disabled={disabled}
          className={o === value ? 'on' : ''}
          onClick={() => onChange(o)}
        >
          {o}
        </button>
      ))}
    </div>
  );
}
