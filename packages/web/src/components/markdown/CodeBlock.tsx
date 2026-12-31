import { useEffect, useRef, useState, type JSX } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { ContentLink } from '../ContentLink.js';
import type { HtmlPiece } from './linkHtml.js';

// spec/14 § Main chat panel — a fenced block carries an icon-only copy control
// in its corner. Its own component because it holds the confirmation state, and
// `Markdown` memoises the tree it sits in.
type CopyState = 'idle' | 'copied' | 'failed';

const COPY_STATES: Record<CopyState, { Icon: typeof Copy; label: string }> = {
  idle: { Icon: Copy, label: 'Copy' },
  copied: { Icon: Check, label: 'Copied' },
  failed: { Icon: X, label: 'Copy failed' },
};

/** How long the button holds its confirmation before settling back. */
const COPY_SETTLE_MS = 2000;

export function CodeBlock({
  source,
  className,
  pieces,
}: {
  source: string;
  className: string;
  pieces: readonly HtmlPiece[];
}): JSX.Element {
  const [state, setState] = useState<CopyState>('idle');
  const settleTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);

  const copy = (): void => {
    const settle = (next: CopyState): void => {
      setState(next);
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => setState('idle'), COPY_SETTLE_MS);
    };
    // NO fallback path: a browser with no clipboard API, and a write the user
    // or the page's permissions refuse, both land on `failed` and say so on the
    // button — a copy that silently did nothing is the worst outcome here.
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(source))
      .then(
        () => settle('copied'),
        () => settle('failed'),
      );
  };

  const { Icon, label } = COPY_STATES[state];
  return (
    <div className="md-code">
      <pre className="md-pre">
        <code className={className}>
          {pieces.map(({ html, href }, i) => {
            // highlight.js returns sanitised HTML for the known grammar.
            const words = <span key={i} dangerouslySetInnerHTML={{ __html: html }} />;
            return href === null ? (
              words
            ) : (
              <ContentLink key={i} className="text-link" href={href}>
                {words}
              </ContentLink>
            );
          })}
        </code>
      </pre>
      <button
        type="button"
        className="md-copy"
        data-testid="code-copy"
        data-state={state}
        title={label}
        aria-label={label}
        onClick={copy}
      >
        <Icon size={14} aria-hidden />
      </button>
    </div>
  );
}
