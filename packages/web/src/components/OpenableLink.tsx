// An anchor or a button for something Patch can open. Click, ⌘-click, middle-click
// and the right-click menu all come from `useOpenable` (spec/14 § Opening things).
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, JSX } from 'react';
import { pathOf } from '../layout/tabKinds.js';
import type { Intent } from '../model/place.js';
import type { Ref } from '../model/types.js';
import { useOpenable } from '../lib/open.js';

interface OpenableProps {
  opens: Ref;
  /** What a plain click does; links inside content pass 'side'. */
  intent?: Intent;
  /** A chat's jump target. */
  seq?: number;
}

type Handlers = 'onClick' | 'onAuxClick' | 'onContextMenu';

export function OpenableLink({
  opens,
  intent,
  seq,
  children,
  ...rest
}: OpenableProps & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, Handlers | 'href'>): JSX.Element {
  const { menu, ...handlers } = useOpenable(opens, intent, seq);
  return (
    <>
      <a {...rest} href={pathOf(opens)} {...handlers}>
        {children}
      </a>
      {menu}
    </>
  );
}

export function OpenableButton({
  opens,
  intent,
  seq,
  children,
  ...rest
}: OpenableProps & Omit<ButtonHTMLAttributes<HTMLButtonElement>, Handlers>): JSX.Element {
  const { menu, ...handlers } = useOpenable(opens, intent, seq);
  return (
    <>
      <button type="button" {...rest} {...handlers}>
        {children}
      </button>
      {menu}
    </>
  );
}
