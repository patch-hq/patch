// CodeCells — a six-digit sign-in code as six boxes, the same on both devices
// (spec/14 § Pairing screen): the approving device shows it read-only, the new
// device types into it. Typing goes into one real input laid over the boxes,
// so paste, autofill of one-time codes and the keyboard all work as usual.

import type { JSX } from 'react';

export const CODE_LENGTH = 6;

interface Props {
  value: string;
  testId: string;
  /** Typing; absent for a code that is only shown. */
  onChange?: (value: string) => void;
  /** The code was refused: the boxes turn the danger colour, and the next digit starts again. */
  bad?: boolean;
  /** Held while a typed code is checked: read-only, so focus stays in the boxes. */
  disabled?: boolean;
  label: string;
}

export function CodeCells({ value, testId, onChange, bad, disabled, label }: Props): JSX.Element {
  const digits = value.slice(0, CODE_LENGTH).split('');
  const cells = Array.from({ length: CODE_LENGTH }, (_, i) => (
    <span
      key={i}
      className={
        onChange !== undefined && !disabled && i === digits.length ? 'cell active' : 'cell'
      }
      aria-hidden="true"
    >
      {digits[i] ?? ''}
    </span>
  ));
  const cls = ['code-cells', onChange === undefined ? 'readonly' : '', bad ? 'bad' : '']
    .filter(Boolean)
    .join(' ');
  if (onChange === undefined) {
    return (
      <div className={cls} data-testid={testId} role="img" aria-label={`${label} ${value}`}>
        {cells}
      </div>
    );
  }
  return (
    <div className={cls}>
      {cells}
      <input
        className="code-cells-input"
        data-testid={testId}
        aria-label={label}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={bad ? CODE_LENGTH * 2 : CODE_LENGTH}
        value={value}
        readOnly={disabled}
        autoFocus
        onChange={(e) => {
          const typed = e.target.value.replace(/\D/g, '');
          // After a refused code the next digit, or a pasted code, starts a new one.
          onChange(
            bad && typed.length > CODE_LENGTH
              ? typed.slice(CODE_LENGTH)
              : typed.slice(0, CODE_LENGTH),
          );
        }}
      />
    </div>
  );
}
