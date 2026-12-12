import { useRef, type JSX, type RefObject } from 'react';
import { Check, Copy } from 'lucide-react';
import { COPY_FAILED, useCopy } from '../../lib/useCopy.js';

/** An icon button that copies `text`; says so on the button, and says when it could not. */
export function CopyIcon({
  text,
  title = 'Copy',
  testId,
  selectRef,
  className = 'btn wh-ib',
}: {
  text: string;
  title?: string;
  testId?: string;
  /** Selected when the clipboard refuses, so the text can be copied by hand. */
  selectRef?: RefObject<HTMLElement | null>;
  className?: string;
}): JSX.Element {
  const fallback = useRef<HTMLElement>(null);
  const { state, copy } = useCopy(text, selectRef ?? fallback);
  const label = state === 'copied' ? 'Copied' : state === 'failed' ? COPY_FAILED : title;
  return (
    <button
      type="button"
      className={className}
      title={label}
      aria-label={label}
      data-testid={testId}
      data-copy-state={state}
      onClick={copy}
    >
      {state === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
    </button>
  );
}
