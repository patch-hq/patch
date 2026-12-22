// The "Change provider" control on the out-of-usage banner: a button that opens a menu of what the
// chat can move to, or sits disabled with the reason on hover.

import { type JSX } from 'react';
import { MenuButton } from './MenuButton.js';
import type { LimitControl } from '@patch/wire';

export function LimitMenu({
  kind,
  label,
  control,
  className,
  onOpen,
  choose,
}: {
  kind: 'account' | 'provider';
  label: string;
  control: LimitControl & { options: { id: string; label: string }[] };
  /** The trigger button's classes. */
  className: string;
  onOpen?: () => void;
  choose: (id: string) => void;
}): JSX.Element {
  if (!control.enabled) {
    return (
      <button
        type="button"
        className={className}
        data-testid={`rate-limit-change-${kind}`}
        data-enabled="false"
        aria-disabled
        title={control.reason}
      >
        {label} <span aria-hidden>▾</span>
      </button>
    );
  }
  return (
    <MenuButton
      triggerProps={{
        className,
        'data-testid': `rate-limit-change-${kind}`,
        'data-enabled': 'true',
      }}
      onOpen={onOpen}
      popup="menu"
      popupClassName="limit-menu"
      popupTestId={`rate-limit-${kind}-menu`}
      trigger={
        <>
          {label} <span aria-hidden>▾</span>
        </>
      }
    >
      {(close) =>
        control.options.map((o) => (
          <button
            key={o.id}
            type="button"
            className="menu-item"
            role="menuitem"
            data-testid={`rate-limit-${kind}-option`}
            onClick={() => {
              close();
              choose(o.id);
            }}
          >
            {o.label}
          </button>
        ))
      }
    </MenuButton>
  );
}
