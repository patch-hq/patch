// The one in-flow strip: a toned dot, a line of text, and actions on the right.
// The tone shows on the dot and the ground; the text stays ink. Danger is the
// only tone that interrupts a screen reader.

import type { JSX, ReactNode } from 'react';
import { CloseIcon } from './icons.js';

export type BannerTone = 'info' | 'warn' | 'danger' | 'muted';

export function Banner({
  tone,
  testId,
  className,
  actions,
  children,
  ...data
}: {
  tone: BannerTone;
  testId: string;
  /** Where the strip sits: `banner-shell` for the app frame, `banner-chat` for a chat panel. */
  className: 'banner-shell' | 'banner-chat';
  actions?: ReactNode | false;
  children: ReactNode;
  [attr: `data-${string}`]: string;
}): JSX.Element {
  return (
    <div
      className={`banner banner-${tone} ${className}`}
      data-testid={testId}
      role={tone === 'danger' ? 'alert' : 'status'}
      {...data}
    >
      <div className="banner-text">
        <span>{children}</span>
      </div>
      {actions ? <div className="banner-actions">{actions}</div> : null}
    </div>
  );
}

export function BannerDismiss({
  label,
  testId,
  onClick,
}: {
  label: string;
  testId: string;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      className="icon-btn banner-x"
      data-testid={testId}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <CloseIcon />
    </button>
  );
}
