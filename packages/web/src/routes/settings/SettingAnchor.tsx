// Where a setting sits on its page, so a search result or a link can land on it: the page scrolls
// to it and tints it for a moment.

import type { SettingId } from '@patch/wire/settings';
import { createContext, useContext, useEffect, useRef, type JSX, type ReactNode } from 'react';

export interface RequestedSetting {
  id: string | undefined;
  /** Counts the requests, so asking for the same setting again lands on it again. */
  request: number;
}

const RequestedSettingContext = createContext<RequestedSetting>({ id: undefined, request: 0 });
export const RequestedSettingProvider = RequestedSettingContext.Provider;

export function SettingAnchor({
  id,
  children,
}: {
  id: SettingId;
  children: ReactNode;
}): JSX.Element {
  const requested = useContext(RequestedSettingContext);
  const ref = useRef<HTMLDivElement>(null);
  const isTarget = requested.id === id;
  useEffect(() => {
    if (isTarget) ref.current?.scrollIntoView({ block: 'start' });
  }, [isTarget, requested.request]);
  return (
    <div
      ref={ref}
      className="set-entry"
      data-setting={id}
      aria-current={isTarget ? 'location' : undefined}
    >
      {children}
      {isTarget ? <i key={requested.request} className="set-entry-found" aria-hidden /> : null}
    </div>
  );
}
