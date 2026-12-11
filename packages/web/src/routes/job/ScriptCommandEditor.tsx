import { flushSync } from 'react-dom';
import { Suspense, lazy, useState, type JSX } from 'react';
import { MONACO_THEME } from '../../lib/monacoTheme.js';

/**
 * Monaco, behind the same self-hosted bootstrap the editor rail uses — the
 * bundled module is handed to `@monaco-editor/loader` before
 * `@monaco-editor/react` can reach for the CSP-blocked CDN, and it is lazy so a
 * job form that is mostly text inputs does not drag the editor into the entry
 * chunk.
 */
const ScriptMonaco = lazy(async () => {
  await import('../../lib/monaco-loader.js');
  const m = await import('@monaco-editor/react');
  return { default: m.Editor };
});

/** Collapsed and expanded heights for the command editor, in px. */
const SCRIPT_EDITOR_HEIGHT = 200;
const SCRIPT_EDITOR_HEIGHT_EXPANDED = 640;

/**
 * The `script` action's command, as a code editor.
 *
 * `command` is not a one-liner: it is handed to `bash -lc` whole, so the RIGHT
 * place for a gate's logic is here, in the job, where the app that runs it can
 * show it (see `ScriptAction`). A gate kept in a file on the host instead is
 * invisible from every surface — which is how the user ended up unable to see when
 * photo-triage and foreman decide to spend money, or to change the hours they
 * keep, without going and reading bash over ssh.
 *
 * Which makes a 4-row `<textarea>` the wrong control, so this is Monaco with
 * shell highlighting, and `Edit` grows it to something you can actually work a
 * script in. Collapsed is still a real editor, not a preview — the button
 * changes the room, never the writability.
 */
export function ScriptCommandEditor({
  value,
  onChange,
  name,
  heading = 'Command · run by `bash -lc` in the folder above',
  hint,
  reloadKey = 0,
}: {
  value: string;
  onChange: (next: string) => void;
  /**
   * Which command this is — `script` for the action's, `gate` for the gate's. One
   * job can carry BOTH, so each needs its own ids AND its own Monaco model path:
   * two editors left on the default path share one model, and typing in either
   * would write to both.
   */
  name: 'script' | 'gate';
  heading?: string;
  /** What this particular command is for. A gate's contract is not an action's. */
  hint?: JSX.Element;
  /**
   * Bump to reload the buffer from `value`. Monaco owns the TEXT once mounted —
   * the form owns only what gets SAVED — so this is the one thing that replaces
   * what is on screen, and the parent bumps it exactly when a DIFFERENT document
   * arrives (the job loaded from the API).
   *
   * It is an explicit key rather than "did `value` change?" because that question
   * cannot be answered here without losing keystrokes. The form's value arrives
   * back a render or two after the keystroke that caused it, so an effect
   * watching it sees a string that is already stale and re-applies it to a live
   * model, swallowing everything typed since. Comparing against the last value
   * emitted narrows the window but does not close it — the effect still runs for
   * intermediate renders. Typing `TYPED_OK=1` gave `TY_OK=1` before, and
   * `TYPED_O` after. Only the parent knows which changes are a new document.
   */
  reloadKey?: number;
}): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="job-script-editor" data-testid={`job-${name}-editor`}>
      <div className="job-script-editor-head">
        <span>{heading}</span>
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
      {/* What this command is expected to do, stated where it gets written. */}
      <p className="job-script-hint">
        {hint ?? (
          <>
            Print what you did on every fire, last line — it becomes the run’s headline. Announce a
            chat you start with <code>patch:chat &lt;chatId&gt;</code> so the run links to it. Exit
            non-zero only for a fault.
          </>
        )}
      </p>
    </div>
  );
}
