import type { JSX, ReactNode } from 'react';
import type { FormContext, JobDraft, Problems } from '@patch/client';
import type { WebhookLast } from '@patch/wire/jobs';
import { Toggle } from '../../../components/Toggle.js';

export type Edit = (change: (draft: JobDraft) => JobDraft) => void;

export interface SectionProps {
  draft: JobDraft;
  update: Edit;
  problems: Problems;
  /** The account's zone, and where a new check goes. */
  ctx: FormContext;
  /** The last request the job's webhook received. */
  last: WebhookLast | undefined;
}

/**
 * One row of the form: its name on the left, the control on the right, and the
 * problem with it underneath. `field` names the problem so a refused save can
 * scroll to the first one.
 */
export function Row({
  label,
  error,
  field,
  children,
  under,
  labelFor,
  wide,
}: {
  label?: string;
  error?: string | undefined;
  field?: string;
  children: ReactNode;
  /** Quiet text under the control: the schedule's summary. */
  under?: ReactNode;
  labelFor?: string;
  /** Spans both columns: the check and the prompt have no caption. */
  wide?: boolean;
}): JSX.Element {
  return (
    <div className={wide ? 'jf-row jf-wide' : 'jf-row'} data-field={field}>
      {wide ? null : (
        <label className="jf-label" htmlFor={labelFor}>
          {label}
        </label>
      )}
      <div className="jf-ctl">
        {children}
        {under ? <div className="jf-under">{under}</div> : null}
        {error ? (
          <div
            className="jf-problem"
            role="alert"
            data-testid={field ? `problem-${field}` : undefined}
          >
            {error}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A captioned control for the webhook pieces that predate the rows; the same look as `Row`. */
export function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string | undefined;
  children: ReactNode;
  /** Kept for the callers that set it: a row names all its controls already. */
  group?: boolean;
}): JSX.Element {
  return (
    <Row label={label} error={error}>
      {children}
    </Row>
  );
}

/** A switch with its name on the left, like every other row. */
export function ToggleRow({
  label,
  checked,
  onChange,
  testid,
}: {
  label: string;
  checked: boolean;
  onChange(next: boolean): void;
  testid: string;
}): JSX.Element {
  return (
    <Row label={label}>
      <Toggle checked={checked} onChange={onChange} testid={testid} ariaLabel={label} />
    </Row>
  );
}

/** A whole-number box where empty means unset. */
export function NumberBox({
  value,
  onChange,
  testid,
  label,
  placeholder,
  step = 1,
}: {
  value: number | null | undefined;
  onChange(next: number | null): void;
  testid: string;
  label: string;
  placeholder?: string;
  step?: number | 'any';
}): JSX.Element {
  return (
    <input
      type="number"
      className="jf-num"
      min={step === 'any' ? 0 : 1}
      step={step}
      value={value ?? ''}
      placeholder={placeholder ?? ''}
      aria-label={label}
      data-testid={testid}
      onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
    />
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
  value: T | null;
  options: ReadonlyArray<readonly [T, string]>;
  onChange(next: T): void;
  testid: string;
  label: string;
}): JSX.Element {
  return (
    <div className="jf-seg" role="group" aria-label={label} data-testid={testid}>
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          className={value === id ? 'on' : undefined}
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

/** A sub-heading inside More options. */
export function SubHeading({ children }: { children: ReactNode }): JSX.Element {
  return <h3 className="jf-sub">{children}</h3>;
}
