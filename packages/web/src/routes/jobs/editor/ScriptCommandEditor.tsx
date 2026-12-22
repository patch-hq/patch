import { createEditor, type Editor } from '@patch/editor';
import { flushSync } from 'react-dom';
import { useEffect, useRef, useState, type JSX } from 'react';

/** Collapsed and expanded heights for the command editor, in px. */
const SCRIPT_EDITOR_HEIGHT = 200;
const SCRIPT_EDITOR_HEIGHT_EXPANDED = 640;

/**
 * A job's `script` command or gate command, as a shell editor. The command is
 * handed to `bash -lc` whole, so it is a program, not a one-liner; `Edit` grows
 * the editor, never changes whether it is writable.
 */
export function ScriptCommandEditor({
  value,
  onChange,
  name,
  heading = 'Command',
  title,
  reloadKey = 0,
}: {
  value: string;
  onChange: (next: string) => void;
  /** `script` or `gate`: one job can carry both. */
  name: 'script' | 'gate';
  heading?: string;
  /** Tooltip for the heading: what exit codes mean for this command. */
  title?: string;
  /**
   * Bump to reload the buffer from `value`, when a different document arrives.
   * The editor owns the text once mounted: re-applying a value that trails the
   * keystrokes by a render swallows what was typed since.
   */
  reloadKey?: string | number;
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
    <div className="job-script-editor" data-testid={`job-${name}-editor`}>
      <div className="job-script-editor-head">
        <span title={title}>{heading}</span>
        <button
          type="button"
          className="btn btn-lg"
          data-testid={`job-${name}-expand`}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Collapse' : 'Edit'}
        </button>
      </div>
      <div
        ref={host}
        className="job-script-editor-body"
        style={{ height: expanded ? SCRIPT_EDITOR_HEIGHT_EXPANDED : SCRIPT_EDITOR_HEIGHT }}
      />
    </div>
  );
}
