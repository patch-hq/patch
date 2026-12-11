import type { JSX, ReactNode } from 'react';
import type { JobDraft } from '../model/draft.js';
import type { Problems } from '../model/validate.js';

export type Edit = (change: (draft: JobDraft) => JobDraft) => void;

export interface SectionProps {
  draft: JobDraft;
  update: Edit;
  problems: Problems;
}

/** A captioned control with the problem the model found for it underneath. */
export function Field({
  label,
  error,
  children,
  group,
}: {
  label: string;
  error?: string | undefined;
  children: ReactNode;
  /** Several controls under one caption: a label around buttons would name them all after itself. */
  group?: boolean;
}): JSX.Element {
  const Tag = group ? 'div' : 'label';
  return (
    <Tag className="je-field">
      <span>{label}</span>
      {children}
      {error ? <span className="je-error">{error}</span> : null}
    </Tag>
  );
}

/** A whole-number box where empty means unset. */
export function NumberField({
  label,
  value,
  onChange,
  testid,
  placeholder,
  error,
  step = 1,
}: {
  label: string;
  value: number | null | undefined;
  onChange(next: number | null): void;
  testid: string;
  placeholder?: string;
  error?: string | undefined;
  step?: number | 'any';
}): JSX.Element {
  return (
    <Field label={label} error={error}>
      <input
        type="number"
        min={step === 'any' ? 0 : 1}
        step={step}
        value={value ?? ''}
        placeholder={placeholder ?? 'None'}
        data-testid={testid}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
      />
    </Field>
  );
}

/** Pill buttons for choosing one of a few. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  testid,
  label,
}: {
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange(next: T): void;
  testid: string;
  label: string;
}): JSX.Element {
  return (
    <div className="je-seg" role="group" aria-label={label} data-testid={testid}>
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          className={value === id ? 'chip chip-lg selected' : 'chip chip-lg'}
          aria-pressed={value === id}
          data-testid={`${testid}-${id}`}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
