import type { ComponentProps, JSX } from 'react';
import { ChevronDown } from 'lucide-react';

/** The app's dropdown; the look is `.select` in primitives/select.css. `className` places it. */
export function Select({ className, ...props }: ComponentProps<'select'>): JSX.Element {
  return (
    <span className={className === undefined ? 'select' : `select ${className}`}>
      {/* eslint-disable-next-line no-restricted-syntax -- the one place it is drawn */}
      <select {...props} />
      <ChevronDown size={16} aria-hidden />
    </span>
  );
}
