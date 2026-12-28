import { createEditor, type Editor } from '@patch/editor';
import { flushSync } from 'react-dom';
import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';

/** The tallest the command editor grows to, in px; it is as short as what is typed until then. */
const MAX_HEIGHT = 240;
const MAX_HEIGHT_EXPANDED = 640;

/**
 * A shell command in a box with a caption: a job's script, or its check. The
 * command is handed to `bash -lc` whole, so it is a program, not a one-liner;
 * the expand button grows the editor, never changes whether it is writable.
 * `bar` sits beside the caption (Test check); `children` under the editor (the
 * test's result).
 */
export function CommandCard({
  title,
  name,
  value,
  onChange,
  reloadKey = 0,
  bar,
  titleExtra,
  children,
  error,
}: {
  title: string;
  /** `script` or `gate`: one job can carry both. */
  name: 'script' | 'gate';
  value: string;
  onChange: (next: string) => void;
  /**
   * Bump to reload the buffer from `value`, when a different document arrives.
   * The editor owns the text once mounted: re-applying a value that trails the
   * keystrokes by a render swallows what was typed since.
   */
  reloadKey?: string | number;
  bar?: ReactNode;
  /** Beside the caption: where the check runs, when that is not where the job does. */
  titleExtra?: ReactNode;
  children?: ReactNode;
  error?: string | undefined;
}): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  useEffect(() => {
    if (!host.current) return;
    const editor: Editor = createEditor(host.current, {
      path: 'command.sh',
      doc: latest.current.value,
      // A click on Save can be handled against the render before an edit; commit each edit now.
      onChange: (e) => flushSync(() => latest.current.onChange(e.getText())),
    });
    return () => editor.destroy();
  }, [reloadKey]);

  return (
    <div className="jf-box jf-command" data-testid={`job-${name}-editor`} data-field={name}>
      <div className="jf-bar">
        <span className="jf-bar-title">{title}</span>
        {titleExtra}
        <span className="jf-bar-gap" />
        {bar}
        <button
          type="button"
          className="jf-icon"
          data-testid={`job-${name}-expand`}
          aria-expanded={expanded}
          aria-label={expanded ? 'Make smaller' : 'Make larger'}
          title={expanded ? 'Make smaller' : 'Make larger'}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
        </button>
      </div>
      <div
        ref={host}
        className="jf-command-body"
        style={{ maxHeight: expanded ? MAX_HEIGHT_EXPANDED : MAX_HEIGHT }}
      />
      {children}
      {error ? (
        <div className="jf-problem jf-problem-in" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
