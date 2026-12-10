// An anchor or a button for something Patch can open. Click, ⌘-click, middle-click
// and the right-click menu all come from `useOpenable` (spec/14 § Opening things).
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, JSX } from 'react';
import { pathOf } from '../layout/tabKinds.js';
import type { Intent } from '../model/place.js';
import type { Ref } from '../model/types.js';
import { useOpenable } from '../lib/useOpenable.js';

interface OpenableProps {
  opens: Ref;
  /** What a plain click does; links inside content pass 'side'. */
  intent?: Intent;
  /** A chat's jump target. */
  seq?: number;
  /** Runs on a plain click, before the ref opens. */
  onOpen?: () => void;
}

type Handlers = 'onClick' | 'onAuxClick' | 'onContextMenu';

export function OpenableLink({
  opens,
  intent,
  seq,
  onOpen,
  children,
  ...rest
}: OpenableProps & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, Handlers | 'href'>): JSX.Element {
  const { menu, onClick, ...handlers } = useOpenable(opens, intent, seq);
  return (
    <>
      <a
        {...rest}
        href={pathOf(opens)}
        {...handlers}
        onClick={(e) => {
          onOpen?.();
          onClick(e);
        }}
      >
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
  onOpen,
  children,
  ...rest
}: OpenableProps & Omit<ButtonHTMLAttributes<HTMLButtonElement>, Handlers>): JSX.Element {
  const { menu, onClick, ...handlers } = useOpenable(opens, intent, seq);
  return (
    <>
      <button
        type="button"
        {...rest}
        {...handlers}
        onClick={(e) => {
          onOpen?.();
          onClick(e);
        }}
      >
        {children}
      </button>
      {menu}
    </>
  );
}
