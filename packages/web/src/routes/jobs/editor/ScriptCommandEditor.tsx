import { flushSync } from 'react-dom';
import { Suspense, lazy, useState, type JSX } from 'react';
import { MONACO_THEME } from '../../../lib/monacoTheme.js';

/**
 * Monaco, behind the same self-hosted bootstrap the editor rail uses — the
 * bundled module is handed to `@monaco-editor/loader` before
 * `@monaco-editor/react` can reach for the CSP-blocked CDN, and it is lazy so a
 * job form that is mostly text inputs does not drag the editor into the entry
 * chunk.
 */
const ScriptMonaco = lazy(async () => {
  await import('../../../lib/monaco-loader.js');
  const m = await import('@monaco-editor/react');
  return { default: m.Editor };
});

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
  /**
   * `script` or `gate`. One job can carry both, and editors on the same Monaco
   * model path would write to each other.
   */
  name: 'script' | 'gate';
  heading?: string;
  /** Tooltip for the heading: what exit codes mean for this command. */
  title?: string;
  /**
   * Bump to reload the buffer from `value`, when a different document arrives.
   * Monaco owns the text once mounted: re-applying a value that trails the
   * keystrokes by a render swallows what was typed since.
   */
  reloadKey?: string | number;
}): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="job-script-editor" data-testid={`job-${name}-editor`}>
      <div className="job-script-editor-head">
        <span title={title}>{heading}</span>
        <button
          type="button"
          className="job-script-expand"
          data-testid={`job-${name}-expand`}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Collapse' : 'Edit'}
        </button>
      </div>
      <div
        className="job-script-editor-body"
        style={{ height: expanded ? SCRIPT_EDITOR_HEIGHT_EXPANDED : SCRIPT_EDITOR_HEIGHT }}
      >
        <Suspense fallback={<div className="editor-loading">Loading editor…</div>}>
          <ScriptMonaco
            key={reloadKey}
            defaultValue={value}
            path={`job-${name}-command`}
            language="shell"
            theme={MONACO_THEME}
            options={{
              minimap: { enabled: false },
              // Monaco measures its container once at mount; without this the
              // editor keeps that height through the Edit toggle and ends up
              // drawn at 200px inside a 640px box.
              automaticLayout: true,
              scrollBeyondLastLine: false,
              lineNumbers: 'on',
              tabSize: 2,
              wordWrap: 'on',
            }}
            // Monaco reports edits from outside React, so a plain state update
            // is queued at default priority — and a click on Save (or any
            // field) can then be handled against the render before it, saving
            // the command short of its last keystrokes. Commit each edit now.
            onChange={(next) => flushSync(() => onChange(next ?? ''))}
            loading={<div className="editor-loading">Loading editor…</div>}
          />
        </Suspense>
      </div>
    </div>
  );
}
